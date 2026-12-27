// One long-lived psql connection, so a test can make thousands of database calls quickly.
import { spawn } from 'node:child_process';

export const lit = (v) => v === null || v === undefined ? 'null'
  : Array.isArray(v) ? `array[${v.map((x) => lit(x)).join(',')}]${v.every((x) => typeof x === 'number') ? '::bigint[]' : '::text[]'}`
  : typeof v === 'number' || typeof v === 'boolean' ? String(v)
  : typeof v === 'object' ? `${lit(JSON.stringify(v))}::jsonb` : `'${String(v).replace(/'/g, "''")}'`;

export function openDb(name) {
  const p = spawn('psql', ['-h', process.env.PGHOST || '/tmp/pg', '-U', 'postgres', '-X', '-q', '-t', '-A', '-d', name], { stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = '', n = 0, tail = Promise.resolve();
  const waiting = [];
  p.stdout.on('data', (d) => {
    buf += d;
    for (;;) {
      const w = waiting[0];
      const m = w && new RegExp(`${w.mark} (\\w+) (.*)\\n`).exec(buf);
      if (!m) return;
      const out = buf.slice(0, m.index).trim();
      buf = buf.slice(m.index + m[0].length); waiting.shift();
      if (m[1] === '00000') w.resolve(out); else w.reject(new Error(m[2]));
    }
  });
  const sql = (q) => {
    const run = () => new Promise((resolve, reject) => {
      const mark = `@@${++n}@@`;
      waiting.push({ mark, resolve, reject });
      p.stdin.write(`${q};\n\\set state :SQLSTATE\n\\if :ERROR\n\\echo ${mark} :state :LAST_ERROR_MESSAGE\n\\else\n\\echo ${mark} 00000 ok\n\\endif\n`);
    });
    return (tail = tail.then(run, run));
  };
  const call = async (fn, args = {}) => JSON.parse((await sql(
    `select to_json(public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(', ')}))`)) || 'null');
  return { sql, call, rows: async (q) => JSON.parse(await sql(`select coalesce(json_agg(x), '[]') from (${q}) x`)), close: () => p.stdin.end() };
}
