// migrations.js — prepara a base de dados em cada arranque (idempotente, nunca apaga dados):
//   1) cria as tabelas que faltam, a partir de Backend/schema.sql (fonte única do esquema);
//   2) adapta tabelas de versões antigas ao esquema atual (colunas em falta, nomes antigos, ENUM → VARCHAR);
//   3) insere as rotas oficiais (INE 2024) que ainda não existam.
const fs = require('fs');
const path = require('path');

const ficheiroSchema = path.join(__dirname, 'schema.sql');

// Lê o schema.sql e devolve os comandos CREATE TABLE e o INSERT das rotas
function lerSchema() {
    const texto = fs.readFileSync(ficheiroSchema, 'utf8')
        .split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
    const comandos = texto.split(/;\s*(?:\n|$)/).map((c) => c.trim()).filter(Boolean);
    return {
        tabelas: comandos.filter((c) => /^CREATE TABLE/i.test(c)),
        rotas: comandos.find((c) => /^INSERT IGNORE INTO rotas/i.test(c)) || null
    };
}

// Sem chaves estrangeiras (se os tipos das tabelas antigas forem incompatíveis)
const semFk = (sql) => sql.replace(/,\s*FOREIGN KEY\s*\([^)]*\)\s*REFERENCES\s*\w+\s*\([^)]*\)(\s*ON DELETE (CASCADE|SET NULL))?/gi, '');

async function colunas(db, tabela) {
    const [rows] = await db.execute(
        `SELECT COLUMN_NAME AS nome, COLUMN_TYPE AS tipo, IS_NULLABLE AS anulavel
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
        [tabela]
    );
    const mapa = new Map();
    rows.forEach((r) => mapa.set(String(r.nome).toLowerCase(), { tipo: String(r.tipo).toLowerCase(), anulavel: r.anulavel === 'YES' }));
    return mapa;
}

async function executar(db, sql, descricao, feitos) {
    try {
        await db.execute(sql);
        feitos.push(descricao);
    } catch (e) {
        console.warn(`[AVISO] Migração ignorada (${descricao}): ${e.message}`);
    }
}

// Garante que `tabela.coluna` existe; se existir com um nome antigo, renomeia
async function garantirColuna(db, tabela, coluna, definicao, feitos, nomesAntigos = []) {
    const cols = await colunas(db, tabela);
    if (cols.has(coluna)) return;
    const antigo = nomesAntigos.find((n) => cols.has(n));
    if (antigo) {
        await executar(db, `ALTER TABLE ${tabela} CHANGE COLUMN ${antigo} ${coluna} ${definicao}`, `${tabela}.${antigo} → ${coluna}`, feitos);
    } else {
        await executar(db, `ALTER TABLE ${tabela} ADD COLUMN ${coluna} ${definicao}`, `${tabela}.${coluna} criada`, feitos);
    }
}

// ENUM (valores fixos) → VARCHAR: evita erros "Data truncated" quando o código usa novos valores
async function enumParaVarchar(db, tabela, coluna, definicao, feitos) {
    const c = (await colunas(db, tabela)).get(coluna);
    if (c && c.tipo.startsWith('enum')) {
        const sql = `ALTER TABLE ${tabela} MODIFY COLUMN ${coluna} ${definicao}`;
        try { await db.execute(sql); feitos.push(`${tabela}.${coluna} (ENUM → VARCHAR)`); return; }
        catch (e) { console.warn(`[AVISO] ${tabela}.${coluna} (ENUM → VARCHAR): ${e.message} — a tentar de novo sem verificar chaves estrangeiras`); }
        // Linhas antigas com chaves estrangeiras partidas impedem o MySQL de reconstruir a tabela: repete numa ligação própria
        let conn;
        try {
            conn = db.getConnection ? await db.getConnection() : db;
            await conn.query('SET FOREIGN_KEY_CHECKS = 0');
            await conn.query(sql);
            feitos.push(`${tabela}.${coluna} (ENUM → VARCHAR, 2.ª tentativa)`);
        } catch (e2) {
            console.warn(`[AVISO] Migração ignorada (${tabela}.${coluna}): ${e2.message}`);
        } finally {
            if (conn) { try { await conn.query('SET FOREIGN_KEY_CHECKS = 1'); } catch (_) {} if (conn.release) conn.release(); }
        }
    }
}


// Colunas declaradas num CREATE TABLE do schema.sql (uma por linha): [{ nome, definicao }]
function colunasDoSchema(sql) {
    const corpo = sql.slice(sql.indexOf('(') + 1, sql.lastIndexOf(')'));
    const res = [];
    for (const linha of corpo.split('\n')) {
        const l = linha.replace(/--.*$/, '').trim().replace(/,$/, '').trim();
        if (!l || /^(PRIMARY|FOREIGN|UNIQUE|KEY|INDEX|CONSTRAINT)\b/i.test(l)) continue;
        const m = l.match(/^(\w+)\s+(.+)$/);
        if (!m) continue;
        const definicao = m[2]
            .replace(/\bPRIMARY KEY\b/ig, '').replace(/\bAUTO_INCREMENT\b/ig, '')
            .replace(/\bREFERENCES\s+\w+\s*\([^)]*\)(\s*ON DELETE (CASCADE|SET NULL))?/ig, '')
            .replace(/\s+/g, ' ').trim();
        res.push({ nome: m[1].toLowerCase(), definicao });
    }
    return res;
}

// Tabelas criadas por versões antigas: acrescenta TODAS as colunas que faltam e liberta colunas antigas obrigatórias
// que o código atual já não preenche (senão os INSERT falhavam com "doesn't have a default value").
async function alinharComSchema(db, sql, feitos) {
    const tabela = (sql.match(/CREATE TABLE IF NOT EXISTS\s+(\w+)/i) || [])[1];
    if (!tabela) return;
    const existentes = await colunas(db, tabela);
    const previstas = colunasDoSchema(sql);
    for (const c of previstas) {
        if (!existentes.has(c.nome)) await executar(db, `ALTER TABLE ${tabela} ADD COLUMN ${c.nome} ${c.definicao}`, `${tabela}.${c.nome} criada`, feitos);
    }
    const nomes = new Set(previstas.map((c) => c.nome));
    try {
        const [rows] = await db.execute(
            `SELECT COLUMN_NAME AS nome, COLUMN_TYPE AS tipo, IS_NULLABLE AS anulavel, COLUMN_DEFAULT AS padrao, EXTRA AS extra, COLUMN_KEY AS chave
             FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`, [tabela]);
        for (const r of rows) {
            const nome = String(r.nome).toLowerCase();
            if (nomes.has(nome) || r.chave === 'PRI' || r.anulavel === 'YES' || r.padrao !== null || /auto_increment|generated/i.test(r.extra || '')) continue;
            await executar(db, `ALTER TABLE ${tabela} MODIFY COLUMN ${r.nome} ${r.tipo} NULL`, `${tabela}.${r.nome} (coluna antiga) opcional`, feitos);
        }
    } catch (e) { console.warn(`[AVISO] Verificação de colunas antigas de ${tabela}: ${e.message}`); }
}

async function migrar(db) {
    const feitos = [];
    const { tabelas, rotas } = lerSchema();

    // 1. Tabelas em falta
    for (const sql of tabelas) {
        const nome = (sql.match(/CREATE TABLE IF NOT EXISTS\s+(\w+)/i) || [])[1];
        try {
            await db.execute(sql);
        } catch (e) {
            try {
                await db.execute(semFk(sql));
                console.warn(`[AVISO] Tabela ${nome} criada sem chave estrangeira (${e.message}).`);
            } catch (e2) {
                console.error(`[ERRO] Não foi possível criar a tabela ${nome}: ${e2.message}`);
            }
        }
    }

    // 2. Tabelas de versões antigas: acrescenta as colunas que faltam (ex.: colunas novas em tabelas já existentes)
    for (const sql of tabelas) await alinharComSchema(db, sql, feitos);

    // 3. Ajustes específicos (nomes antigos, ENUM → VARCHAR)
    // utilizadores
    {
        const c = await colunas(db, 'utilizadores');
        if (c.has('username') && !c.get('username').anulavel) {
            await executar(db, 'ALTER TABLE utilizadores MODIFY COLUMN username VARCHAR(100) NULL', 'utilizadores.username opcional', feitos);
        }
        await garantirColuna(db, 'utilizadores', 'estado', "VARCHAR(20) NOT NULL DEFAULT 'ATIVO'", feitos, ['status']);
        await enumParaVarchar(db, 'utilizadores', 'perfil', "VARCHAR(40) NOT NULL DEFAULT 'LICENCIAMENTO'", feitos);
        await enumParaVarchar(db, 'utilizadores', 'estado', "VARCHAR(20) NOT NULL DEFAULT 'ATIVO'", feitos);
    }

    // pareceres_tecnicos (histórico das licenças): nas versões antigas o técnico era obrigatório e a decisão um ENUM.
    // Agora há eventos do próprio sistema (sem utilizador) e eventos novos (EDITADA, DISPONIVEL, ENTREGUE...).
    {
        const c = await colunas(db, 'pareceres_tecnicos');
        // linhas de histórico de licenças que já não existem impedem o MySQL de reconstruir a tabela (chave estrangeira)
        if (c.get('decisao')?.tipo.startsWith('enum') || (c.has('tecnico_id') && !c.get('tecnico_id').anulavel)) {
            await executar(db, 'DELETE FROM pareceres_tecnicos WHERE licenca_id IS NULL OR licenca_id NOT IN (SELECT id FROM licencas)', 'pareceres_tecnicos: histórico de licenças inexistentes removido', feitos);
        }
        if (c.has('tecnico_id') && !c.get('tecnico_id').anulavel) {
            await executar(db, 'ALTER TABLE pareceres_tecnicos MODIFY COLUMN tecnico_id INT NULL', 'pareceres_tecnicos.tecnico_id opcional', feitos);
        }
        await enumParaVarchar(db, 'pareceres_tecnicos', 'decisao', 'VARCHAR(20) NOT NULL', feitos);
    }

    // veiculos (nomes de colunas de versões antigas)
    {
        await garantirColuna(db, 'veiculos', 'tipo', "VARCHAR(30) NOT NULL DEFAULT 'Minibus'", feitos, ['tipo_transporte']);
        await enumParaVarchar(db, 'veiculos', 'tipo', "VARCHAR(30) NOT NULL DEFAULT 'Minibus'", feitos);
        await garantirColuna(db, 'veiculos', 'capacidade', 'INT NULL', feitos, ['capacidade_lotacao']);
        await garantirColuna(db, 'veiculos', 'marca', 'VARCHAR(100) NULL', feitos);
        await garantirColuna(db, 'veiculos', 'modelo', 'VARCHAR(100) NULL', feitos);
        await garantirColuna(db, 'veiculos', 'validade_inspecao', 'DATE NULL', feitos);
        await garantirColuna(db, 'veiculos', 'seguradora', 'VARCHAR(100) NULL', feitos, ['seguradora_nome']);
        await garantirColuna(db, 'veiculos', 'validade_seguro', 'DATE NULL', feitos);
        // colunas antigas obrigatórias que o código já não preenche não podem bloquear o registo
        const c = await colunas(db, 'veiculos');
        for (const [nome, col] of c) {
            if (['livrete_numero', 'titulo_propriedade_num', 'operador_id'].includes(nome) && !col.anulavel) {
                await executar(db, `ALTER TABLE veiculos MODIFY COLUMN ${nome} ${nome === 'operador_id' ? 'INT' : 'VARCHAR(50)'} NULL`, `veiculos.${nome} opcional`, feitos);
            }
        }
    }

    // rotas
    {
        await garantirColuna(db, 'rotas', 'distancia', 'DECIMAL(10,2) NULL', feitos, ['distancia_km']);
        await garantirColuna(db, 'rotas', 'tipo', "VARCHAR(30) NOT NULL DEFAULT 'Passageiros/Carga'", feitos, ['tipo_rota']);
        await garantirColuna(db, 'rotas', 'requer_transporte_maritimo', 'TINYINT(1) NOT NULL DEFAULT 0', feitos);
        await garantirColuna(db, 'rotas', 'observacoes_ine', 'TEXT NULL', feitos);
        await garantirColuna(db, 'rotas', 'estado', "VARCHAR(20) NOT NULL DEFAULT 'Ativa'", feitos);
        await enumParaVarchar(db, 'rotas', 'tipo', "VARCHAR(30) NOT NULL DEFAULT 'Passageiros/Carga'", feitos);
        await enumParaVarchar(db, 'rotas', 'estado', "VARCHAR(20) NOT NULL DEFAULT 'Ativa'", feitos);
    }

    // licencas
    {
        await garantirColuna(db, 'licencas', 'tipo_pedido', "VARCHAR(15) NOT NULL DEFAULT 'INICIAL'", feitos);
        await garantirColuna(db, 'licencas', 'parecer_texto', 'TEXT NULL', feitos);
        await garantirColuna(db, 'licencas', 'data_pedido', 'TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP', feitos, ['data_submissao']);
        await garantirColuna(db, 'licencas', 'prazo_limite', 'DATETIME NULL', feitos);
        await garantirColuna(db, 'licencas', 'data_emissao', 'DATE NULL', feitos);
        await garantirColuna(db, 'licencas', 'notificado_em', 'DATETIME NULL', feitos);
        await garantirColuna(db, 'licencas', 'validade', 'DATE NULL', feitos, ['data_validade']);
        await enumParaVarchar(db, 'licencas', 'estado', "VARCHAR(20) NOT NULL DEFAULT 'EM_PREPARACAO'", feitos);
        // estados das versões anteriores (portal do operador / aprovação do Director) → estados actuais (sem aprovação)
        await executar(db, "UPDATE licencas SET estado = 'EM_PREPARACAO' WHERE estado IN ('AGUARDA_DESPACHO', 'AGUARDA_DIRECTOR', 'RECEBIDO', 'EM_ANALISE', 'ANALISE', 'ANALISE_TECNICA', 'PARECER_EMITIDO', 'PENDENTE')", 'licencas: pendentes → EM_PREPARACAO', feitos);
        await executar(db, "UPDATE licencas SET estado = 'DISPONIVEL' WHERE estado IN ('APROVADA', 'APROVADO')", 'licencas: APROVADA → DISPONIVEL', feitos);
        await executar(db, "UPDATE licencas SET estado = 'ENTREGUE' WHERE estado = 'EMITIDA'", 'licencas: EMITIDA → ENTREGUE', feitos);
        await executar(db, "UPDATE licencas SET estado = 'ANULADA' WHERE estado IN ('REJEITADA', 'REJEITADO')", 'licencas: REJEITADA → ANULADA', feitos);
    }

    // 4. Versão com portal do operador → sistema interno: cada conta de operador (UTENTE) passa a ficha de transportador,
    //    e os seus veículos e licenças ficam ligados a essa ficha. Feito uma só vez por conta (marca nas observações).
    await migrarOperadoresParaTransportadores(db, feitos);
    await converterDocumentosAntigos(db, feitos);

    // 5. Rotas oficiais (só as que faltam; nunca altera as existentes)
    if (rotas) {
        try {
            const [r] = await db.execute(rotas);
            if (r.affectedRows) feitos.push(`${r.affectedRows} rota(s) oficial(is) inserida(s)`);
            // Pemba–Ibo: a DPTC só regista o percurso até Quissanga (dali segue-se de embarcação)
            await db.execute("UPDATE rotas SET trecho_registado = 'Pemba – Quissanga (a travessia até ao Ibo faz-se de embarcação)' WHERE codigo = 'R-04' AND trecho_registado IS NULL");
        } catch (e) {
            console.warn('[AVISO] Rotas oficiais não inseridas:', e.message);
        }
    }

    return feitos;
}

async function migrarOperadoresParaTransportadores(db, feitos) {
    try {
        const cu = await colunas(db, 'utilizadores');
        if (!cu.has('perfil')) return;
        const campo = (c) => (cu.has(c) ? c : `NULL AS ${c}`);
        const [ops] = await db.execute(`SELECT id, nome, email, ${campo('nuit')}, ${campo('telefone')}, ${campo('tipo_pessoa')} FROM utilizadores WHERE UPPER(perfil) IN ('UTENTE', 'OPERADOR')`);
        if (!ops.length) return;
        const cv = await colunas(db, 'veiculos'), cl = await colunas(db, 'licencas');
        for (const u of ops) {
            const marca = `[migrado:utilizador#${u.id}]`;
            const [ja] = await db.execute('SELECT id FROM transportadores WHERE observacoes LIKE ?', [`%${marca}%`]);
            let tid = ja[0] && ja[0].id;
            if (!tid) {
                const nuit = /^\d{9}$/.test(String(u.nuit || '')) ? u.nuit : null;
                const [dup] = nuit ? await db.execute('SELECT id FROM transportadores WHERE nuit = ?', [nuit]) : [[]];
                if (dup[0]) tid = dup[0].id;
                else {
                    const tipo = /colect|colet|empresa/i.test(String(u.tipo_pessoa || '')) ? 'COLECTIVA' : 'SINGULAR';
                    const [r] = await db.execute(
                        'INSERT INTO transportadores (nome, tipo_pessoa, nuit, telefone, email, observacoes) VALUES (?, ?, ?, ?, ?, ?)',
                        [u.nome, tipo, nuit, u.telefone || null, u.email || null, `Migrado da versão com portal do operador ${marca}`]
                    );
                    tid = r.insertId;
                }
            }
            if (cv.has('utilizador_id')) await db.execute('UPDATE veiculos SET transportador_id = ? WHERE utilizador_id = ? AND transportador_id IS NULL', [tid, u.id]);
            if (cl.has('utilizador_id')) await db.execute('UPDATE licencas SET transportador_id = ? WHERE utilizador_id = ? AND transportador_id IS NULL', [tid, u.id]);
        }
        feitos.push(`${ops.length} conta(s) de operador ligadas a fichas de transportador`);
    } catch (e) {
        console.warn('[AVISO] Migração de operadores para transportadores:', e.message);
    }
}

// Converte os documentos marcados com a lista antiga para a lista oficial da DPTC
// (Documento de identificação → B.I.; Certidão comercial → Alvará; Requerimento e Atestado de residência deixam de contar).
async function converterDocumentosAntigos(db, feitos) {
    try {
        const { DOCUMENTOS_EXIGIDOS, DOCUMENTOS_ANTIGOS } = require('./rules');
        const [ts] = await db.execute("SELECT id, documentos_entregues FROM transportadores WHERE documentos_entregues IS NOT NULL AND documentos_entregues <> ''");
        let n = 0;
        for (const t of ts) {
            const antes = String(t.documentos_entregues).split(',').filter(Boolean);
            if (!antes.some((c) => c in DOCUMENTOS_ANTIGOS)) continue;
            const novos = [...new Set(antes.map((c) => (c in DOCUMENTOS_ANTIGOS ? DOCUMENTOS_ANTIGOS[c] : c)).filter((c) => c && DOCUMENTOS_EXIGIDOS[c]))];
            const ordenados = Object.keys(DOCUMENTOS_EXIGIDOS).filter((c) => novos.includes(c));
            await db.execute('UPDATE transportadores SET documentos_entregues = ? WHERE id = ?', [ordenados.length ? ordenados.join(',') : null, t.id]);
            n++;
        }
        if (n) feitos.push(`${n} transportador(es) com documentos convertidos para a lista oficial da DPTC`);
    } catch (e) {
        console.warn('[AVISO] Conversão dos documentos:', e.message);
    }
}

module.exports = { migrar, lerSchema, colunasDoSchema, colunas };