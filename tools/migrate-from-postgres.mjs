#!/usr/bin/env node
// Chuyển dữ liệu từ hệ thống cũ (PostgreSQL/PostGIS + thư mục storage/) sang Cloudflare (D1 + R2).
//
// 1) Xuất SQL cho D1 (không sửa gì ở Postgres – chỉ đọc):
//      node cloudflare/tools/migrate-from-postgres.mjs export --database-url postgresql://... [--out cloudflare/tools/out]
//    → tạo các file out/data-0001.sql, data-0002.sql… (mỗi file ≤ ~4 MB)
// 2) Nạp vào D1 (đã chạy migrations trước đó):
//      node cloudflare/tools/migrate-from-postgres.mjs import-d1 [--remote|--local] [--env dev]
// 3) Chép file sang R2 (giữ nguyên khoá, đặt đúng Content-Type; bỏ qua cache "pyramid", tile rỗng):
//      node cloudflare/tools/migrate-from-postgres.mjs upload-r2 --storage ./storage [--remote|--local] [--bucket vreg-files] [--concurrency 6]
//    Kho file rất lớn (hàng chục nghìn file): nên dùng rclone với S3 API của R2 (xem README).
//
// Bảng tạm (phiên đăng nhập, lượt đăng nhập sai, lượt xem gần đây) không chuyển – người dùng chỉ cần đăng nhập lại.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const HERE = dirname(fileURLToPath(import.meta.url));
const API_DIR = join(HERE, '..', 'api');
const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i > 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def;
};
const flag = (name) => args.includes(`--${name}`);
const OUT = resolve(opt('out', join(HERE, 'out')));

// Thứ tự nạp theo khoá ngoại (D1 hoãn kiểm tra khoá ngoại tới cuối mỗi file)
const TABLES = [
  'users', 'projects', 'project_user_access', 'map_files', 'georeference_jobs', 'map_layers', 'map_features', 'parcels', 'properties',
  'property_history', 'property_media', 'models_3d', 'model_3d_files', 'panoramas', 'news_posts', 'news_images', 'news_projects',
  'documents', 'document_projects', 'document_files', 'site_settings', 'contact_messages', 'audit_logs',
];

/** Cột của từng bảng D1, đọc từ migration (nguồn duy nhất). */
function d1Columns() {
  const sql = readFileSync(join(API_DIR, 'migrations', '0001_init.sql'), 'utf8');
  const out = {};
  for (const m of sql.matchAll(/CREATE TABLE (\w+) \(([\s\S]*?)\n\);/g)) {
    const cols = [];
    for (let line of m[2].split('\n')) {
      line = line.replace(/--.*$/, '').trim();
      if (!line || /^(UNIQUE|PRIMARY|CHECK|FOREIGN|CONSTRAINT)\b/i.test(line)) continue;
      // "min_x REAL, min_y REAL, max_x REAL, max_y REAL" – nhiều cột trên một dòng
      for (const part of line.split(/,(?![^(]*\))/)) {
        const name = part.trim().split(/\s+/)[0];
        if (name && /^[a-z_][a-z0-9_]*$/.test(name) && !/^(unique|primary|check|foreign)$/i.test(name)) cols.push(name);
      }
    }
    out[m[1]] = cols;
  }
  return out;
}

/** Biểu thức Postgres cho cột D1 khác tên/kiểu (hình học → GeoJSON + khung bao). */
function overrides(table, pg) {
  const o = {};
  const bbox = (g, prefix = '') => {
    o[`${prefix}min_x`] = `ST_XMin(${g})`; o[`${prefix}min_y`] = `ST_YMin(${g})`;
    o[`${prefix}max_x`] = `ST_XMax(${g})`; o[`${prefix}max_y`] = `ST_YMax(${g})`;
  };
  if (pg.has('location')) { o.lng = 'ST_X(location)'; o.lat = 'ST_Y(location)'; }
  switch (table) {
    case 'projects':
      o.boundary_geojson = 'ST_AsGeoJSON(boundary, 7)';
      bbox('boundary');
      break;
    case 'map_layers': {
      const ext = `COALESCE(t.extent, (SELECT ST_SetSRID(ST_Extent(f.geometry)::geometry, 4326) FROM map_features f WHERE f.layer_id = t.id))`;
      o.extent_geojson = 'ST_AsGeoJSON(t.extent, 7)';
      bbox(ext);
      o.feature_count = '(SELECT count(*) FROM map_features f WHERE f.layer_id = t.id)';
      break;
    }
    case 'map_features':
      o.geometry = 'ST_AsGeoJSON(geometry, 7)';
      o.geom_type = 'GeometryType(geometry)';
      bbox('geometry');
      break;
    case 'parcels':
      o.geometry = 'ST_AsGeoJSON(geometry, 7)';
      bbox('geometry');
      break;
    case 'properties':
      o.footprint = 'ST_AsGeoJSON(footprint, 7)';
      bbox('footprint', 'fp_');
      break;
    case 'panoramas':
      o.capture_date = "to_char(capture_date, 'YYYY-MM-DD')";
      break;
  }
  return o;
}

const GEOM_TYPES = {
  POINT: 'Point', MULTIPOINT: 'MultiPoint', LINESTRING: 'LineString', MULTILINESTRING: 'MultiLineString',
  POLYGON: 'Polygon', MULTIPOLYGON: 'MultiPolygon', GEOMETRYCOLLECTION: 'GeometryCollection',
};

function lit(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return `'${v.toISOString()}'`;
  if (Buffer.isBuffer(v)) return `X'${v.toString('hex')}'`;
  if (typeof v === 'object') return `'${JSON.stringify(v).replace(/'/g, "''")}'`;
  const s = String(v);
  if (/^-?\d+(\.\d+)?$/.test(s) && s.length < 16) return s; // numeric/bigint của pg trả về chuỗi
  return `'${s.replace(/'/g, "''")}'`;
}

async function exportSql() {
  const url = opt('database-url', process.env.DATABASE_URL);
  if (!url) throw new Error('Thiếu --database-url (hoặc biến DATABASE_URL)');
  const require = createRequire(join(HERE, 'package.json'));
  const pg = require('pg');
  pg.types.setTypeParser(1082, (s) => s); // DATE giữ nguyên YYYY-MM-DD
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  mkdirSync(OUT, { recursive: true });
  const cols = d1Columns();
  let fileNo = 0, buf = '', total = 0;
  const flush = () => {
    if (!buf) return;
    fileNo += 1;
    const name = join(OUT, `data-${String(fileNo).padStart(4, '0')}.sql`);
    writeFileSync(name, `PRAGMA defer_foreign_keys = on;\n${buf}`);
    buf = '';
  };
  const warnings = [];
  for (const table of TABLES) {
    const d1 = cols[table];
    if (!d1) { warnings.push(`Bảng D1 ${table} không có trong migration`); continue; }
    const { rows: pgCols } = await client.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [table],
    );
    if (!pgCols.length) { console.log(`- ${table}: không có ở Postgres, bỏ qua`); continue; }
    const have = new Set(pgCols.map((r) => r.column_name));
    const ov = overrides(table, have);
    const select = d1.map((c) => {
      if (ov[c]) return `${ov[c]} AS "${c}"`;
      if (have.has(c)) return `t."${c}"`;
      if (c === 'id') return 'gen_random_uuid()::text AS "id"';
      if (/_at$/.test(c) && ['created_at', 'granted_at', 'uploaded_at', 'updated_at'].includes(c)) return `now() AS "${c}"`;
      warnings.push(`${table}.${c}: không có ở Postgres → NULL`);
      return `NULL AS "${c}"`;
    });
    // Thứ tự phải duy nhất (thêm id) – nếu không, LIMIT/OFFSET bỏ sót/lặp dòng có cùng created_at
    const order = have.has('id') ? (have.has('created_at') ? ' ORDER BY t.created_at, t.id' : ' ORDER BY t.id') : (have.has('created_at') ? ' ORDER BY t.created_at' : '');
    const cursorSql = `SELECT ${select.join(', ')} FROM ${table} t${order}`;
    let offset = 0, n = 0;
    for (;;) {
      const { rows } = await client.query(`${cursorSql} LIMIT 2000 OFFSET ${offset}`);
      for (const r of rows) {
        if (r.geom_type) r.geom_type = GEOM_TYPES[String(r.geom_type).toUpperCase()] ?? r.geom_type;
        if (table === 'projects') {
          r.boundary_hash = r.boundary_geojson ? createHash('sha256').update(r.boundary_geojson).digest('hex').slice(0, 12) : null;
        }
        buf += insertSql(table, d1, r);
        if (buf.length > 4_000_000) flush();
      }
      n += rows.length;
      offset += rows.length;
      if (rows.length < 2000) break;
    }
    total += n;
    console.log(`- ${table}: ${n} dòng`);
  }
  flush();
  await client.end();
  for (const w of [...new Set(warnings)]) console.warn(`  ! ${w}`);
  console.log(`Xong: ${total} dòng → ${fileNo} file trong ${OUT}`);
}

// D1 giới hạn mỗi câu SQL 100 KB. Hàng có giá trị chữ rất dài (hình học GeoJSON lớn) → chèn với chuỗi rỗng
// rồi nối dần bằng UPDATE … SET col = col || '…' (mỗi câu < 90 KB).
const STMT_MAX = 90_000;
const PIECE = 60_000;
const NL = String.fromCharCode(10);
function insertSql(table, cols, r) {
  const vals = cols.map((c) => lit(r[c]));
  const stmt = (vs) => `INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${vs.join(', ')});${NL}`;
  const sql = stmt(vals);
  if (sql.length <= STMT_MAX || !cols.includes('id')) return sql;
  const big = cols.filter((c, i) => r[c] !== null && typeof r[c] === 'object' && !(r[c] instanceof Date) && !Buffer.isBuffer(r[c]) ? vals[i].length > 10_000 : typeof r[c] === 'string' && vals[i].length > 10_000);
  let out = stmt(cols.map((c, i) => (big.includes(c) ? "''" : vals[i])));
  for (const c of big) {
    const v = typeof r[c] === 'string' ? r[c] : JSON.stringify(r[c]);
    for (let i = 0; i < v.length; i += PIECE) {
      out += `UPDATE ${table} SET ${c} = ${c} || ${lit(v.slice(i, i + PIECE))} WHERE id = ${lit(r.id)};${NL}`;
    }
  }
  return out;
}

function run(cmdName, cmdArgs, cwd) {
  return new Promise((ok, fail) => {
    // Windows cần shell để chạy npx.cmd → tự đặt nháy cho đối số có dấu cách (đường dẫn kiểu "Web cuda homeland")
    const win = process.platform === 'win32';
    const quoted = win ? cmdArgs.map((a) => (/[ "&|<>^()]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a)) : cmdArgs;
    execFile(cmdName, quoted, { cwd, shell: win, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) fail(new Error(`${stderr || stdout || err.message}`.slice(-2000)));
      else ok(stdout);
    });
  });
}

function where() {
  const mode = flag('local') ? '--local' : '--remote';
  const envName = opt('env');
  return { mode, env: envName ? ['--env', envName] : [], db: envName === 'dev' ? 'vreg-dev' : 'vreg' };
}

/** File SQLite của D1 local mà `wrangler dev` dùng (api/.wrangler/state/v3/d1/...). */
function localD1File() {
  const dir = join(API_DIR, '.wrangler', 'state', 'v3', 'd1', 'miniflare-D1DatabaseObject');
  const found = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite') : [];
  if (found.length !== 1) {
    throw new Error(`Cần đúng 1 CSDL D1 local trong ${dir} (thấy ${found.length}). Chạy "npx wrangler d1 migrations apply vreg --local" trước.`);
  }
  return join(dir, found[0]);
}

async function importD1() {
  const { mode, env, db } = where();
  const files = readdirSync(OUT).filter((f) => /^data-\d+\.sql$/.test(f)).sort();
  if (!files.length) throw new Error(`Không có file data-*.sql trong ${OUT} – hãy chạy "export" trước`);
  if (mode === '--local' && !env.length) {
    // Local: ghi thẳng vào file SQLite trong một giao dịch – vài chục giây thay vì hàng giờ qua `wrangler d1 execute`.
    // Hãy tắt `wrangler dev` trước khi chạy.
    const { DatabaseSync } = await import('node:sqlite');
    const sqlite = new DatabaseSync(localD1File());
    sqlite.exec('PRAGMA foreign_keys = OFF; PRAGMA synchronous = OFF; BEGIN');
    for (const f of files) {
      process.stdout.write(`\rNạp ${f}…`);
      sqlite.exec(readFileSync(join(OUT, f), 'utf8').replace(/^PRAGMA defer_foreign_keys = on;/m, ''));
    }
    sqlite.exec('COMMIT');
    const bad = sqlite.prepare('PRAGMA foreign_key_check').all();
    sqlite.close();
    console.log(`\nXong ${files.length} file. Lỗi khoá ngoại: ${bad.length}`);
    return;
  }
  for (const f of files) {
    process.stdout.write(`Nạp ${f}… `);
    await run('npx', ['wrangler', 'd1', 'execute', db, mode, '--yes', '--file', join(OUT, f), ...env], API_DIR);
    console.log('xong');
  }
}

const MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.pdf': 'application/pdf',
  '.glb': 'model/gltf-binary', '.dxf': 'image/vnd.dxf', '.dwg': 'image/vnd.dwg', '.geojson': 'application/geo+json',
  '.json': 'application/json', '.zip': 'application/zip', '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'pyramid') continue; // cache cũ của server, không cần trên Workers
      // Tile cũ chỉ là cache từng ô đã xem, khoá vùng cắt khác bản mới → bỏ qua (khu quản trị tự dựng lại bộ tile đầy đủ)
      if (e.name.startsWith('tiles-') && !flag('with-tile-cache')) continue;
      yield* walk(p);
    } else if (e.isFile()) yield p;
  }
}

async function uploadR2() {
  const root = resolve(opt('storage', join(HERE, '..', '..', 'storage')));
  if (!existsSync(root)) throw new Error(`Không thấy thư mục ${root}`);
  const bucket = opt('bucket', where().env.length ? 'vreg-files-dev' : 'vreg-files');
  const { mode } = where();
  const conc = Math.max(1, Math.min(16, Number(opt('concurrency', 6))));
  const files = [...walk(root)].filter((p) => statSync(p).size > 0); // tile rỗng = ô trống → Worker trả 204
  console.log(`${files.length} file → R2 ${bucket} (${mode})`);
  let done = 0, failed = 0;
  const queue = [...files];
  if (mode === '--local') {
    // Local: ghi qua binding R2 của Miniflare (cùng thư mục .wrangler/state mà `wrangler dev` dùng) – nhanh hơn
    // gọi `wrangler r2 object put` cho từng file. Hãy tắt `wrangler dev` trước khi chạy.
    const req = createRequire(join(HERE, '..', 'web', 'package.json'));
    const { getPlatformProxy } = await import(pathToFileURL(req.resolve('wrangler')).href);
    const { env: bindings, dispose } = await getPlatformProxy({
      configPath: join(API_DIR, 'wrangler.toml'), environment: opt('env'), remoteBindings: false,
      persist: { path: join(API_DIR, '.wrangler', 'state', 'v3') }, // cùng chỗ với `wrangler dev` trong api/
    });
    try {
      await Promise.all(Array.from({ length: conc }, async () => {
        for (let p = queue.shift(); p; p = queue.shift()) {
          const key = relative(root, p).split(sep).join('/');
          const type = MIME[extname(p).toLowerCase()] ?? 'application/octet-stream';
          try {
            await bindings.FILES.put(key, readFileSync(p), { httpMetadata: { contentType: type } });
          } catch (e) {
            failed += 1;
            console.error(`\n  ! ${key}: ${e.message}`);
          }
          done += 1;
          if (done % 100 === 0 || done === files.length) process.stdout.write(`\r  ${done}/${files.length}`);
        }
      }));
    } finally {
      await dispose();
    }
    console.log(`\nXong: ${done - failed} file, lỗi ${failed}`);
    return;
  }
  await Promise.all(Array.from({ length: conc }, async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      const key = relative(root, p).split(sep).join('/');
      const type = MIME[extname(p).toLowerCase()] ?? 'application/octet-stream';
      try {
        await run('npx', ['wrangler', 'r2', 'object', 'put', `${bucket}/${key}`, '--file', p, '--content-type', type, mode], API_DIR);
      } catch (e) {
        failed += 1;
        console.error(`\n  ! ${key}: ${e.message.split('\n').slice(-3).join(' ')}`);
      }
      done += 1;
      if (done % 20 === 0 || done === files.length) process.stdout.write(`\r  ${done}/${files.length}`);
    }
  }));
  console.log(`\nXong: ${done - failed} file, lỗi ${failed}`);
}

const cmds = { export: exportSql, 'import-d1': importD1, 'upload-r2': uploadR2 };
if (!cmds[cmd]) {
  console.log('Cách dùng: node cloudflare/tools/migrate-from-postgres.mjs <export|import-d1|upload-r2> [tuỳ chọn] – xem đầu file.');
  process.exit(1);
}
cmds[cmd]().catch((e) => { console.error(e.message); process.exit(1); });
