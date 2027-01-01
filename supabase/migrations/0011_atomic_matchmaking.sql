-- Atomic sprint allocation. One advisory transaction lock serializes this small queue;
-- a higher-volume allocator can shard by mode once participant uniqueness is preserved.
ALTER TABLE public.match_queue ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now();
REVOKE INSERT, UPDATE, DELETE ON public.match_queue FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.allocate_sprint_match(p_user_id uuid, p_rating integer, p_matches_played integer DEFAULT 15)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz;
  v_joined timestamptz;
  v_buffer integer;
  v_match uuid;
  v_started timestamptz;
  v_opponent uuid;
  v_opponent_rating integer;
  v_questions jsonb;
  v_question_ids jsonb;
  v_q uuid;
  v_a integer;
  v_b integer;
  v_answer integer;
  v_options jsonb;
  v_prompt jsonb;
BEGIN
  IF p_user_id IS NULL OR p_rating IS NULL OR p_rating < 0 OR p_rating > 100000 OR p_matches_played IS NULL OR p_matches_played < 0 THEN
    RAISE EXCEPTION 'Invalid matchmaking arguments';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(492740, 1);
  v_now := clock_timestamp();

  -- A client which disconnected cannot occupy a queue indefinitely.
  DELETE FROM public.match_queue WHERE last_seen_at < v_now - interval '30 seconds';

  -- Sprint duration is 60 seconds; a completed or abandoned sprint must not
  -- block a new match. Final score/reward processing is a separate concern.
  WITH expired AS (
    UPDATE public.matches
       SET status='cancelled', ended_at=v_now
     WHERE status='active' AND (started_at IS NULL OR started_at < v_now - interval '60 seconds')
    RETURNING id
  )
  UPDATE public.battle_state SET status='cancelled' WHERE match_id IN (SELECT id FROM expired);

  SELECT m.id, CASE WHEN m.player1=p_user_id THEN m.player2 ELSE m.player1 END,m.started_at
    INTO v_match, v_opponent,v_started
    FROM public.matches m
   WHERE m.status='active' AND p_user_id IN (m.player1,m.player2)
   ORDER BY m.started_at DESC NULLS LAST, m.id
   LIMIT 1;

  IF v_match IS NOT NULL THEN
    SELECT rating INTO v_opponent_rating FROM public.profiles WHERE id=v_opponent;
  ELSE
    INSERT INTO public.match_queue (user_id,rating,joined_at,last_seen_at)
      VALUES (p_user_id,p_rating,v_now,v_now)
      ON CONFLICT (user_id) DO UPDATE SET rating=EXCLUDED.rating,last_seen_at=EXCLUDED.last_seen_at,
        joined_at=COALESCE(public.match_queue.joined_at,EXCLUDED.joined_at)
      RETURNING joined_at INTO v_joined;
    v_buffer := CASE WHEN p_matches_played < 10 THEN 100 ELSE 50 END
      + floor(greatest(0,extract(epoch FROM v_now-v_joined))/15)::integer*50;
    SELECT q.user_id,q.rating INTO v_opponent,v_opponent_rating
      FROM public.match_queue q
      WHERE q.user_id <> p_user_id AND abs(q.rating::bigint-p_rating) <= v_buffer
        AND NOT EXISTS (
          SELECT 1 FROM public.matches m
          WHERE m.status='active' AND q.user_id IN (m.player1,m.player2)
        )
      ORDER BY q.joined_at,q.user_id LIMIT 1 FOR UPDATE;
    IF v_opponent IS NULL THEN
      RETURN jsonb_build_object('status','queued','totalBuffer',v_buffer,'joinedAt',v_joined);
    END IF;

    INSERT INTO public.matches (player1,player2,status,rating_delta_p1,rating_delta_p2,rematch_count,started_at)
      VALUES (p_user_id,v_opponent,'waiting',abs(p_rating-v_opponent_rating),abs(p_rating-v_opponent_rating),0,v_now)
      RETURNING id,started_at INTO v_match,v_started;

    -- Generate one shared, ordered 60-question sprint set. A failure anywhere in
    -- allocation rolls back the match, associations, state and queue deletion.
    FOR i IN 1..60 LOOP
      v_a := floor(random()*89+11)::integer;
      v_b := floor(random()*12+2)::integer;
      v_answer := v_a * v_b;
      SELECT jsonb_agg(option ORDER BY random()) INTO v_options
        FROM unnest(ARRAY[v_answer,v_answer+10,v_answer-10,v_answer+2]) AS option;
      v_prompt := jsonb_build_object('operand1',v_a,'operand2',v_b,'operator','×','answer',v_answer,'difficulty',2,'options',v_options);
      INSERT INTO public.questions (type,prompt,options,answer,difficulty)
        VALUES ('sprint',v_prompt::text,v_options,v_answer::text,2) RETURNING id INTO v_q;
      INSERT INTO public.match_questions (match_id,question_id,question_order) VALUES (v_match,v_q,i);
    END LOOP;
    INSERT INTO public.battle_state (match_id,current_question,question_started_at,status)
      VALUES(v_match,1,v_now,'active');
    INSERT INTO public.activity_feed (user_id,action,metadata) VALUES
      (p_user_id,'match_started',jsonb_build_object('match_id',v_match,'opponent_id',v_opponent)),
      (v_opponent,'match_started',jsonb_build_object('match_id',v_match,'opponent_id',p_user_id));
    DELETE FROM public.match_queue WHERE user_id IN (p_user_id,v_opponent);
    UPDATE public.matches SET status='active' WHERE id=v_match;
  END IF;

  -- Return the exact same set for both participants and retries. Never pretend
  -- an older partially allocated match is ready; it expires via the sprint duration rule.
  SELECT jsonb_agg(q.prompt::jsonb ORDER BY mq.question_order), jsonb_agg(q.id ORDER BY mq.question_order)
    INTO v_questions,v_question_ids
    FROM public.match_questions mq JOIN public.questions q ON q.id=mq.question_id
   WHERE mq.match_id=v_match AND q.type='sprint' AND q.prompt LIKE '{%';
  IF COALESCE(jsonb_array_length(v_questions),0) <> 60 THEN
    RAISE EXCEPTION 'Existing match has incomplete questions; retry after expiry';
  END IF;
  DELETE FROM public.match_queue WHERE user_id=p_user_id;
  RETURN jsonb_build_object('status','matched','matchId',v_match,'opponentId',v_opponent,'opponentRating',v_opponent_rating,
    'totalBuffer',COALESCE(v_buffer,0),'startedAt',v_started,'questions',v_questions,'questionIds',v_question_ids);
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_sprint_match(uuid,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.allocate_sprint_match(uuid,integer,integer) TO service_role;
