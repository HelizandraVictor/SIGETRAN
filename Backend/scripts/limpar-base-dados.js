// Limpa a base de dados de restos das versões antigas (portal de operadores, fiscalização, pagamentos...).
//   npm run bd:limpar            → só MOSTRA o que seria removido (não altera nada)
//   npm run bd:limpar -- --executar   → guarda uma cópia dos dados removidos em Backend/backups/ e remove
// Fica apenas o que o SIGETRAN usa: as tabelas de schema.sql e as suas colunas.
// Pare o servidor (Ctrl+C) antes de executar.
const fs = require('fs');
const path = require('path');
const db = require('../config/db');
const { lerSchema, colunasDoSchema } = require('../migrations');

const EXECUTAR = process.argv.includes('--executar');
// colunas que as migrações garantem além do schema (mantêm-se)
const EXTRA = { licencas: ['tipo_pedido', 'parecer_texto', 'data_pedido', 'prazo_limite', 'data_emissao', 'notificado_em', 'validade'] };

(async () => {
    try {
        const { tabelas } = lerSchema();
        const previstas = new Map();
        for (const sql of tabelas) {
            const nome = (sql.match(/CREATE TABLE IF NOT EXISTS\s+(\w+)/i) || [])[1];
            if (nome) previstas.set(nome.toLowerCase(), new Set([...colunasDoSchema(sql).map((c) => c.nome), 'id', ...(EXTRA[nome] || [])]));
        }
        const [[base]] = await db.query('SELECT DATABASE() AS nome');
        const [tbs] = await db.query("SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'");
        const existentes = tbs.map((r) => r.t);
        const faltam = [...previstas.keys()].filter((t) => !existentes.map((x) => x.toLowerCase()).includes(t));
        if (faltam.length) { console.error(`[ERRO] Faltam tabelas do SIGETRAN (${faltam.join(', ')}). Arranque o servidor uma vez (npm start) antes de limpar.`); process.exitCode = 1; return; }

        const tabelasARemover = existentes.filter((t) => !previstas.has(t.toLowerCase()));
        const colunasARemover = [];
        for (const t of existentes.filter((x) => previstas.has(x.toLowerCase()))) {
            const [cs] = await db.query('SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION', [t]);
            for (const { c } of cs) if (!previstas.get(t.toLowerCase()).has(c.toLowerCase())) colunasARemover.push([t, c]);
        }

        console.log(`\nBase de dados: ${base.nome}`);
        console.log(`Tabelas do SIGETRAN (ficam): ${[...previstas.keys()].join(', ')}\n`);
        if (!tabelasARemover.length && !colunasARemover.length) { console.log('[OK] A base de dados já está limpa. Nada a remover.'); return; }
        console.log(`Tabelas antigas a remover (${tabelasARemover.length}):`);
        for (const t of tabelasARemover) { const [[n]] = await db.query(`SELECT COUNT(*) AS n FROM \`${t}\``); console.log(`  - ${t} (${n.n} registo(s))`); }
        console.log(`\nColunas antigas a remover (${colunasARemover.length}):`);
        colunasARemover.forEach(([t, c]) => console.log(`  - ${t}.${c}`));

        if (!EXECUTAR) { console.log('\nNada foi alterado. Para remover, pare o servidor e corra:  npm run bd:limpar -- --executar\n'); return; }

        // 1. Cópia de segurança do que vai sair
        const copia = { base: base.nome, data: new Date().toISOString(), tabelas: {}, colunas: {} };
        for (const t of tabelasARemover) { const [rows] = await db.query(`SELECT * FROM \`${t}\``); copia.tabelas[t] = rows; }
        for (const [t, c] of colunasARemover) { const [rows] = await db.query(`SELECT id, \`${c}\` AS valor FROM \`${t}\` WHERE \`${c}\` IS NOT NULL`).catch(() => [[]]); copia.colunas[`${t}.${c}`] = rows; }
        const pasta = path.join(__dirname, '..', 'backups');
        fs.mkdirSync(pasta, { recursive: true });
        const ficheiro = path.join(pasta, `limpeza_${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
        fs.writeFileSync(ficheiro, JSON.stringify(copia, null, 1));
        console.log(`\n[CÓPIA] Dados removidos guardados em ${ficheiro}`);

        // 2. Chaves estrangeiras que apontam para as tabelas/colunas a remover
        const conn = await db.getConnection();
        try {
            const [fks] = await conn.query(`SELECT DISTINCT TABLE_NAME AS t, CONSTRAINT_NAME AS k, COLUMN_NAME AS c, REFERENCED_TABLE_NAME AS rt
                FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL`);
            const remT = new Set(tabelasARemover.map((t) => t.toLowerCase()));
            const remC = new Set(colunasARemover.map(([t, c]) => `${t}.${c}`.toLowerCase()));
            for (const f of fks) {
                if (remT.has(String(f.t).toLowerCase())) continue; // a tabela vai ser apagada
                if (remT.has(String(f.rt).toLowerCase()) || remC.has(`${f.t}.${f.c}`.toLowerCase())) {
                    await conn.query(`ALTER TABLE \`${f.t}\` DROP FOREIGN KEY \`${f.k}\``).then(() => console.log(`  ligação ${f.t}.${f.c} → ${f.rt} removida`)).catch((e) => console.warn(`  [AVISO] ${f.k}: ${e.message}`));
                }
            }
            // 3. Tabelas e colunas
            await conn.query('SET FOREIGN_KEY_CHECKS = 0');
            for (const t of tabelasARemover) { await conn.query(`DROP TABLE IF EXISTS \`${t}\``); console.log(`  tabela ${t} removida`); }
            for (const [t, c] of colunasARemover) {
                await conn.query(`ALTER TABLE \`${t}\` DROP COLUMN \`${c}\``).then(() => console.log(`  coluna ${t}.${c} removida`)).catch((e) => console.warn(`  [AVISO] ${t}.${c}: ${e.message}`));
            }
            await conn.query('SET FOREIGN_KEY_CHECKS = 1');
        } finally { conn.release(); }
        console.log('\n[SUCESSO] Base de dados limpa. Arranque o servidor: npm start\n');
    } catch (e) {
        console.error('[ERRO]', e.message);
        process.exitCode = 1;
    } finally {
        await db.end();
    }
})();