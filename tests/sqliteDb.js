// sqliteDb.js — base de dados VERDADEIRA (SQLite em memória, incluída no Node 22) para os testes.
// Substitui o mysql2 com a mesma interface (pool.execute / getConnection / transações), por isso o servidor
// corre exactamente o mesmo código e as mesmas consultas SQL que em produção (MySQL).
// Traduz só as poucas diferenças de dialecto: NOW()/CURDATE(), INSERT IGNORE, FOR UPDATE, information_schema, ALTER … MODIFY.
// As transacções são serializadas (uma de cada vez): é o comportamento que o "SELECT … FOR UPDATE" garante no MySQL
// para a mesma linha, por isso os testes de concorrência (dois Directores ao mesmo tempo) continuam válidos.
process.removeAllListeners('warning'); // o aviso "SQLite is an experimental feature" não interessa nos testes
const { DatabaseSync } = require('node:sqlite');
const Module = require('module');

function traduzirCreate(sql) {
    let s = sql
        .replace(/\bINT\s+AUTO_INCREMENT\s+PRIMARY\s+KEY\b/gi, 'INTEGER PRIMARY KEY AUTOINCREMENT')
        .replace(/\)\s*ENGINE\s*=[^;]*$/i, ')')
        .replace(/\bCOLLATE\s*=?\s*\w+/gi, '')
        .replace(/\bUNIQUE\s+KEY\s+\w+\s*\(/gi, 'UNIQUE (');
    // linhas "KEY idx (...)" não existem dentro do CREATE TABLE do SQLite
    s = s.split('\n').filter((l) => !/^\s*KEY\s+\w+\s*\(/i.test(l)).join('\n');
    return s.replace(/,(\s*)\)\s*$/, '$1)');
}

function traduzir(sql) {
    let s = sql.trim();
    if (/^(CREATE DATABASE|USE)\b/i.test(s)) return null;
    if (/^ALTER TABLE \w+ (MODIFY|CHANGE) COLUMN/i.test(s)) return null; // o SQLite não precisa (tipos dinâmicos)
    if (/^CREATE TABLE/i.test(s)) return traduzirCreate(s);
    s = s.replace(/\s+FOR UPDATE\s*$/i, '')
        .replace(/^INSERT IGNORE INTO/i, 'INSERT OR IGNORE INTO')
        .replace(/DATE_ADD\(\s*CURDATE\(\)\s*,\s*INTERVAL\s+(\d+)\s+DAY\s*\)/gi, "date('now','localtime','+$1 day')")
        .replace(/DATE_SUB\(\s*CURDATE\(\)\s*,\s*INTERVAL\s+(\d+)\s+DAY\s*\)/gi, "date('now','localtime','-$1 day')")
        .replace(/\bCURDATE\(\)/gi, "date('now','localtime')")
        .replace(/\bNOW\(\)/gi, "datetime('now','localtime')");
    return s;
}

function criar() {
    const bd = new DatabaseSync(':memory:');
    bd.exec('PRAGMA foreign_keys = ON');

    function correr(sql, params = []) {
        if (/FROM information_schema\.COLUMNS/i.test(sql)) {
            const cols = bd.prepare(`PRAGMA table_info(${String(params[0]).replace(/\W/g, '')})`).all();
            return [cols.map((c) => ({
                nome: c.name, tipo: String(c.type || '').toLowerCase(), anulavel: c.notnull ? 'NO' : 'YES',
                padrao: c.dflt_value, extra: '', chave: c.pk ? 'PRI' : ''
            })), []];
        }
        const q = traduzir(sql);
        if (q === null) return [{ affectedRows: 0, insertId: 0 }, []];
        const valores = params.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v instanceof Date ? v.toISOString().slice(0, 19).replace('T', ' ') : v));
        if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(q)) {
            return [bd.prepare(q).all(...valores).map((r) => ({ ...r })), []];
        }
        if (/^\s*CREATE\b/i.test(q)) { bd.exec(q); return [{ affectedRows: 0, insertId: 0 }, []]; }
        try {
            const r = bd.prepare(q).run(...valores);
            return [{ affectedRows: Number(r.changes), insertId: Number(r.lastInsertRowid) }, []];
        } catch (e) {
            // mesma mensagem/código que o mysql2 para chaves duplicadas (o servidor trata ER_DUP_ENTRY)
            if (/UNIQUE constraint failed/i.test(e.message)) { const err = new Error(`Duplicate entry: ${e.message}`); err.code = 'ER_DUP_ENTRY'; err.errno = 1062; throw err; }
            throw e;
        }
    }

    // Uma transacção de cada vez; as consultas fora de transacção esperam que a actual termine
    let fila = Promise.resolve();
    let livre = Promise.resolve();
    const execute = async (sql, params) => { await livre; return correr(sql, params); };

    async function getConnection() {
        let terminar, emTransacao = false;
        const conn = {
            async beginTransaction() {
                const anterior = fila;
                let soltar; const minha = new Promise((r) => { soltar = r; });
                fila = anterior.then(() => minha);
                await anterior;
                livre = minha;
                terminar = soltar; emTransacao = true;
                bd.exec('BEGIN');
            },
            async commit() { if (emTransacao) { bd.exec('COMMIT'); emTransacao = false; terminar(); } },
            async rollback() { if (emTransacao) { bd.exec('ROLLBACK'); emTransacao = false; terminar(); } },
            release() { if (emTransacao) { try { bd.exec('ROLLBACK'); } catch (_) {} emTransacao = false; terminar(); } },
            async execute(sql, params) { await new Promise((r) => setImmediate(r)); return emTransacao ? correr(sql, params) : execute(sql, params); }
        };
        conn.query = conn.execute;
        return conn;
    }

    const pool = { execute, query: execute, getConnection, end: async () => bd.close() };
    // atalhos para os testes prepararem/consultarem dados directamente
    pool._sql = (sql, params = []) => correr(sql, params)[0];
    return { pool, bd };
}

// Faz com que require('mysql2/promise') devolva esta base de dados (o servidor não sabe a diferença)
function instalar() {
    const s = criar();
    const orig = Module._load;
    Module._load = function (req, ...a) { return req === 'mysql2/promise' ? { createPool: () => s.pool } : orig.call(this, req, ...a); };
    return s;
}

module.exports = { criar, instalar };