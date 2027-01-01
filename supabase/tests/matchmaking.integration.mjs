import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import EmbeddedPostgres from 'embedded-postgres';

// Always create a new disposable cluster. No remote DB or user data.
const directory = await mkdtemp(path.join(tmpdir(), 'cortex-match-test-'));
const postgres = new EmbeddedPostgres({
  databaseDir: path.join(directory,'db'), user:'testlocal', password:'synthetic-only',
  port: Number(process.env.MATCH_TEST_PORT || 45491), persistent:true,
  postgresFlags:['-h','127.0.0.1','-c','unix_socket_directories='], autoRehydrateSymlinks:true,
  onLog:()=>{}, onError:console.error
});
const clients=[];
const watchdog = setTimeout(() => {
  console.error('PostgreSQL integration test exceeded 90 seconds');
  process.exit(1);
}, 90000);
try {
  await postgres.initialise();
  await postgres.start();
  const connect=async()=>{const c=postgres.getPgClient(); await c.connect();clients.push(c);return c;};
  const db=await connect();
  await db.query(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY,email text,raw_user_meta_data jsonb);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'authenticated'::text $$;
    CREATE PUBLICATION supabase_realtime;
  `);
  const migrationDir=new URL('../migrations/',import.meta.url);
  for (const file of (await readdir(migrationDir)).filter(f=>/^\d+_.*\.sql$/.test(f)).sort()) {
    await db.query(await readFile(new URL(file,migrationDir),'utf8'));
  }
  const ids=Array.from({length:6},()=>randomUUID());
  for (let i=0;i<ids.length;i++) await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)',[ids[i],`synthetic${i}@example.test`]);
  const allocate=async(client,id)=> (await client.query('SELECT public.allocate_sprint_match($1,1200,15) AS allocation',[id])).rows[0].allocation;
  const first=await allocate(db,ids[0]); assert.equal(first.status,'queued');
  const second=await allocate(db,ids[0]); assert.equal(second.joinedAt,first.joinedAt);
  await db.query("UPDATE public.match_queue SET joined_at=now()-interval '16 seconds' WHERE user_id=$1",[ids[0]]);
  assert.equal((await allocate(db,ids[0])).totalBuffer,100);
  const peers=await Promise.all(ids.slice(0,4).map(()=>connect()));
  await Promise.all(peers.map((c,i)=>allocate(c,ids[i])));
  const all=await Promise.all(peers.map((c,i)=>allocate(c,ids[i])));
  assert.ok(all.every(x=>x.status==='matched' && x.questions.length===60 && x.questionIds.length===60));
  assert.equal(new Set(all.map(x=>x.matchId)).size,2);
  for(let i=0;i<all.length;i++) {
    const other=all.find((x,j)=>i!==j && x.matchId===all[i].matchId);
    assert.deepEqual(other.questionIds,all[i].questionIds);
    assert.deepEqual(other.questions,all[i].questions);
    assert.equal(other.startedAt,all[i].startedAt);
  }
  const duplicate=await db.query("SELECT p,count(*) FROM (SELECT player1 AS p FROM public.matches WHERE status='active' UNION ALL SELECT player2 FROM public.matches WHERE status='active') s GROUP BY p HAVING count(*)>1");
  assert.equal(duplicate.rowCount,0);
  assert.equal((await db.query("SELECT count(*)::int n FROM public.match_queue")).rows[0].n,0);
  const activeIncomplete=await db.query("SELECT m.id FROM public.matches m LEFT JOIN public.match_questions q ON m.id=q.match_id WHERE m.status='active' GROUP BY m.id HAVING count(q.question_id)<>60");
  assert.equal(activeIncomplete.rowCount,0);
  assert.equal((await db.query("SELECT has_function_privilege('authenticated','public.allocate_sprint_match(uuid,integer,integer)','EXECUTE') allowed")).rows[0].allowed,false);

  const queued=await allocate(db,ids[4]);
  await db.query(`
    CREATE FUNCTION public.fail_test_allocation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END $$;
    CREATE TRIGGER fail_test_allocation BEFORE INSERT ON public.match_questions FOR EACH ROW EXECUTE FUNCTION public.fail_test_allocation();
  `);
  await assert.rejects(allocate(db,ids[5]),/synthetic failure/);
  assert.equal((await db.query("SELECT count(*)::int n FROM public.matches")).rows[0].n,2);
  assert.equal((await allocate(db,ids[4])).joinedAt,queued.joinedAt);
  await db.query("DROP TRIGGER fail_test_allocation ON public.match_questions");
  const recovered=await allocate(db,ids[5]);
  assert.equal(recovered.status,'matched');
  assert.equal((await allocate(db,ids[4])).matchId,recovered.matchId);
  await db.query("UPDATE public.matches SET started_at=now()-interval '61 seconds' WHERE id=$1",[recovered.matchId]);
  assert.equal((await allocate(db,ids[4])).status,'queued');
  assert.equal((await db.query("SELECT status FROM public.matches WHERE id=$1",[recovered.matchId])).rows[0].status,'cancelled');
  console.log('PASS: migrations, stable polling, concurrent allocation, shared question IDs, role restriction, rollback/retry and expired match recovery.');
} finally {
  await Promise.all(clients.map(c=>c.end()));
  try { await postgres.stop(); } catch {}
  await rm(directory,{recursive:true,force:true});
  clearTimeout(watchdog);
}
