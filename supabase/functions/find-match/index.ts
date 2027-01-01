// Matchmaking allocation is a single database transaction.
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, accept-encoding',
  'Vary': 'Accept-Encoding',
};
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return response({ error: 'Method not allowed' }, 405);
  const authorization = req.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) return response({ error: 'Authentication required' }, 401);
  let body;
  try { body = await req.json(); } catch { return response({ error: 'Invalid JSON' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return response({ error: 'Invalid request' }, 400);
  const { userId, rating, matchesPlayed = 15, gameMode = 'sprint' } = body;
  if (!Number.isInteger(rating) || rating < 0 || rating > 100000 || !Number.isInteger(matchesPlayed) || matchesPlayed < 0 || gameMode !== 'sprint')
    return response({ error: 'Invalid matchmaking arguments' }, 400);
  try {
    const client = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: { user }, error: authError } = await client.auth.getUser(authorization.slice(7));
    if (authError || !user || userId !== user.id) return response({ error: 'Authentication required' }, 401);
    const { data, error } = await client.rpc('allocate_sprint_match', {
      p_user_id: user.id, p_rating: rating, p_matches_played: matchesPlayed
    });
    if (error) {
      console.warn('Match allocation failed', error.code);
      return response({ error: 'Match allocation unavailable; retry safely.' }, 503);
    }
    return response(data);
  } catch {
    return response({ error: 'Match allocation unavailable; retry safely.' }, 503);
  }
});
