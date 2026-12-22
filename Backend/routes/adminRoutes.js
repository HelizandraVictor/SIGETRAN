// adminRoutes.js — painel (estatísticas e relatórios), contas do pessoal da DPTC e teste de e-mail
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { PERFIS, PERFIS_STAFF, PERFIL_PARA_BD, perfilDaBd, ESTADOS_VIGENTES, dia, diasAte, expirado } = require('../rules');
const { estadoEfetivo } = require('./licencaRoutes');
const { senhaAceitavel, terminarSessoes } = require('./authRoutes');
const auditoria = require('../services/auditoria');
const email = require('../services/emailService');

const idValido = (v) => Number.isInteger(Number(v)) && Number(v) > 0;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
// Palavra-passe temporária fácil de ler e escrever à mão: 4 letras minúsculas + 4 algarismos (ex.: kmwr4827).
// Sem letras e números que se confundem (l/1, o/0, i), nem símbolos.
const LETRAS_CLARAS = 'abcdefghjkmnpqrstuvwxyz';
const senhaTemporaria = () => Array.from({ length: 4 }, () => LETRAS_CLARAS[crypto.randomInt(LETRAS_CLARAS.length)]).join('') + String(crypto.randomInt(2000, 10000));

function registar(app, ctx) {
    const { db, verificarToken, exigirPerfil } = ctx;
    const staff = [verificarToken, exigirPerfil(...require('../rules').PERFIS_LEITURA)];
    const soAdmin = [verificarToken, exigirPerfil(PERFIS.ADMIN)];

    // ---------- Painel e relatórios ----------
    app.get('/api/admin/estatisticas', ...staff, async (req, res) => {
        // Cada parte opcional do painel é calculada à parte: se uma falhar (ex.: tabela antiga),
        // o painel continua a abrir e o erro fica escrito no terminal do servidor.
        const seguro = async (nome, fn, omissao) => {
            try { return await fn(); } catch (e) { console.error(`[ERRO] Estatísticas (${nome}):`, e.message); return omissao; }
        };
        try {
            const [[tr], [ve], [ro]] = await Promise.all([
                db.execute("SELECT COUNT(*) AS total, SUM(CASE WHEN estado = 'ATIVO' THEN 1 ELSE 0 END) AS ativos FROM transportadores"),
                db.execute('SELECT COUNT(*) AS total FROM veiculos'),
                db.execute("SELECT COUNT(*) AS total, SUM(CASE WHEN estado = 'Ativa' THEN 1 ELSE 0 END) AS ativas FROM rotas")
            ]);
            const sqlLics = (extra) => `SELECT l.id, l.referencia, l.numero_oficial, l.estado, l.validade, l.tipo_licenca${extra}, l.rota_id,
                        t.nome AS transportador_nome, t.distrito, v.matricula, r.codigo AS rota_codigo, r.origem AS rota_origem, r.destino AS rota_destino, r.limite_veiculos
                 FROM licencas l LEFT JOIN transportadores t ON t.id = l.transportador_id LEFT JOIN veiculos v ON v.id = l.veiculo_id LEFT JOIN rotas r ON r.id = l.rota_id`;
            let lics;
            try { [lics] = await db.execute(sqlLics(', l.prazo_limite, l.data_pedido, l.origem')); }
            catch (e) { console.error('[AVISO] Estatísticas: licenças sem prazo_limite —', e.message); [lics] = await db.execute(sqlLics('')); }
            const porEstado = {}, porTipo = {}, porDistrito = {}, porRota = new Map();
            let validas = 0, emPreparacao = 0, autorizadas = 0, indeferidas = 0, disponiveis = 0, entregues = 0, foraPrazo = 0;
            const PRAZO_MS = require('../rules').PRAZO_HORAS * 36e5;
            const aExpirar = [];
            for (const l of lics) {
                const e = estadoEfetivo(l);
                porEstado[e] = (porEstado[e] || 0) + 1;
                if (e === 'EM_PREPARACAO') emPreparacao++; else if (e === 'AUTORIZADA') autorizadas++;
                else if (e === 'INDEFERIDA') indeferidas++; else if (e === 'DISPONIVEL') disponiveis++; else if (e === 'ENTREGUE') entregues++;
                if (e === 'EM_PREPARACAO' && l.origem !== 'LIVRO') {
                    const lim = l.prazo_limite ? new Date(String(l.prazo_limite).replace(' ', 'T')) : (l.data_pedido ? new Date(new Date(String(l.data_pedido).replace(' ', 'T')).getTime() + PRAZO_MS) : null);
                    if (lim && !Number.isNaN(lim.getTime()) && lim.getTime() < Date.now()) foraPrazo++;
                }
                if (ESTADOS_VIGENTES.includes(e)) {
                    validas++;
                    porTipo[l.tipo_licenca] = (porTipo[l.tipo_licenca] || 0) + 1;
                    const d = l.distrito || 'Sem distrito';
                    porDistrito[d] = (porDistrito[d] || 0) + 1;
                    if (l.rota_id) {
                        const r = porRota.get(l.rota_id) || { codigo: l.rota_codigo, rota: `${l.rota_origem} – ${l.rota_destino}`, total: 0, limite: l.limite_veiculos || null };
                        r.total++; porRota.set(l.rota_id, r);
                    }
                    const dias = diasAte(l.validade);
                    if (dias !== null && dias <= 30) aExpirar.push({ id: l.id, numero_oficial: l.numero_oficial, referencia: l.referencia, tipo_licenca: l.tipo_licenca, validade: dia(l.validade), dias, matricula: l.matricula, transportador_nome: l.transportador_nome, rota_codigo: l.rota_codigo });
                }
            }
            const [docs] = await seguro('documentos das viaturas', () => db.execute(
                `SELECT v.id, v.matricula, v.validade_inspecao, v.validade_seguro, t.nome AS transportador_nome
                 FROM veiculos v LEFT JOIN transportadores t ON t.id = v.transportador_id
                 WHERE v.validade_inspecao <= DATE_ADD(CURDATE(), INTERVAL 30 DAY) OR v.validade_seguro <= DATE_ADD(CURDATE(), INTERVAL 30 DAY)
                 ORDER BY v.matricula LIMIT 200`
            ), [[]]);
            const [porDistritoT] = await seguro('transportadores por distrito', () => db.execute("SELECT COALESCE(distrito, 'Sem distrito') AS distrito, COUNT(*) AS total FROM transportadores GROUP BY COALESCE(distrito, 'Sem distrito')"), [[]]);
            let notifPendentes = 0;
            try {
                const desde = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
                const [nf] = await db.execute("SELECT COUNT(*) AS n FROM notificacoes WHERE estado <> 'ENVIADA' AND criado_em >= ?", [`${desde} 00:00:00`]);
                notifPendentes = Number(nf[0].n);
            } catch (_) { /* tabela ainda não criada */ }
            const copias = await seguro('cópias de segurança', () => require('./copiaRoutes').estadoCopias(db), { ultimaCopia: null, diasDesdeCopia: null, copiaEmFalta: true });
            const ano = new Date().getFullYear();
            const porMes = await seguro('licenças por mês', () => require('./relatorioRoutes').porMes(db, ano), []);
            res.json({
                ...copias,
                notificacoesNaoEntregues: notifPendentes,
                ano, porMes,
                transportadores: Number(tr[0].total), transportadoresAtivos: Number(tr[0].ativos || 0),
                veiculos: Number(ve[0].total), rotas: Number(ro[0].total), rotasAtivas: Number(ro[0].ativas || 0),
                licencasTotal: lics.length, licencasValidas: validas, emPreparacao, autorizadas, indeferidas, foraPrazo, disponiveis, entregues,
                licencasPorEstado: porEstado, licencasPorTipo: porTipo,
                licencasPorDistrito: porDistrito,
                transportadoresPorDistrito: Object.fromEntries(porDistritoT.map((r) => [r.distrito, Number(r.total)])),
                topRotas: [...porRota.values()].sort((a, b) => b.total - a.total).slice(0, 10),
                licencasAExpirar: aExpirar.sort((a, b) => a.dias - b.dias).slice(0, 100),
                veiculosDocumentos: docs.map((v) => ({
                    ...v, validade_inspecao: dia(v.validade_inspecao) || null, validade_seguro: dia(v.validade_seguro) || null,
                    inspecao_vencida: expirado(v.validade_inspecao), seguro_vencido: expirado(v.validade_seguro)
                })),
                emailConfigurado: typeof email.configurado === 'function' ? email.configurado() : false
            });
        } catch (err) {
            console.error('[ERRO] Estatísticas:', err);
            res.status(500).json({ mensagem: `Erro ao obter as estatísticas: ${err.message}` });
        }
    });

    // ---------- Notificações enviadas aos transportadores (últimas 300) ----------
    app.get('/api/notificacoes', verificarToken, exigirPerfil(...require('../rules').PERFIS_STAFF), async (req, res) => {
        try {
            const where = [], p = [];
            if (['ENVIADA', 'FALHOU', 'SEM_CONTACTO'].includes(req.query.estado)) { where.push('n.estado = ?'); p.push(req.query.estado); }
            if (req.query.estado === 'NAO_ENTREGUE') where.push("n.estado <> 'ENVIADA'");
            const [rows] = await db.execute(
                `SELECT n.id, n.licenca_id, n.transportador_id, n.tipo, n.canal, n.destino, n.estado, n.detalhe, n.criado_em,
                        t.nome AS transportador_nome, t.telefone AS transportador_telefone, l.numero_oficial, l.referencia, v.matricula, u.nome AS utilizador
                 FROM notificacoes n LEFT JOIN transportadores t ON t.id = n.transportador_id LEFT JOIN licencas l ON l.id = n.licenca_id
                 LEFT JOIN veiculos v ON v.id = l.veiculo_id LEFT JOIN utilizadores u ON u.id = n.criado_por
                 ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY n.id DESC LIMIT 300`, p);
            res.json(rows);
        } catch (err) {
            console.error('[ERRO] Listar notificações:', err);
            res.status(500).json({ mensagem: 'Erro ao obter as notificações.' });
        }
    });

    // ---------- Contas do pessoal (só o Administrador) ----------
    app.get('/api/utilizadores', ...soAdmin, async (req, res) => {
        try {
            const [rows] = await db.execute('SELECT id, nome, email, username, telefone, perfil, estado, criado_em FROM utilizadores ORDER BY nome');
            res.json(rows.map((u) => ({ ...u, perfil: perfilDaBd(u.perfil) || 'Sem perfil (escolha o perfil da conta)' })));
        } catch (err) {
            console.error('[ERRO] Utilizadores:', err);
            res.status(500).json({ mensagem: 'Erro ao obter os utilizadores.' });
        }
    });

    app.post('/api/utilizadores', ...soAdmin, async (req, res) => {
        const b = req.body || {};
        const nome = String(b.nome || '').trim().replace(/\s+/g, ' ');
        const mail = String(b.email || '').trim().toLowerCase();
        const perfil = perfilDaBd(b.perfil);
        const telefone = String(b.telefone || '').trim() || null;
        if (nome.length < 3) return res.status(400).json({ mensagem: 'Indique o nome completo.' });
        if (!EMAIL_RE.test(mail)) return res.status(400).json({ mensagem: 'E-mail inválido.' });
        if (!perfil) return res.status(400).json({ mensagem: 'Perfil inválido: Administrador, Funcionário de Licenciamento ou Director.' });
        const gerada = !b.password;
        const senha = gerada ? senhaTemporaria() : String(b.password);
        if (!senhaAceitavel(senha)) return res.status(400).json({ mensagem: 'A palavra-passe deve ter pelo menos 8 caracteres, com letras e números.' });
        try {
            const [r] = await db.execute(
                "INSERT INTO utilizadores (nome, username, email, telefone, password, perfil, estado) VALUES (?, ?, ?, ?, ?, ?, 'ATIVO')",
                [nome, mail, mail, telefone, await bcrypt.hash(senha, 12), PERFIL_PARA_BD[perfil]]
            );
            // Confirma que o perfil ficou gravado (em bases de dados antigas a coluna podia ser um ENUM sem estes valores)
            const [chk] = await db.execute('SELECT perfil FROM utilizadores WHERE id = ?', [r.insertId]);
            if (!perfilDaBd(chk[0] && chk[0].perfil)) {
                await db.execute("ALTER TABLE utilizadores MODIFY COLUMN perfil VARCHAR(40) NOT NULL DEFAULT 'LICENCIAMENTO'").catch((e) => console.error('[ERRO] Coluna perfil:', e.message));
                await db.execute('UPDATE utilizadores SET perfil = ? WHERE id = ?', [PERFIL_PARA_BD[perfil], r.insertId]);
            }
            await auditoria.registarAtividade(db, req.user.id, `Conta criada: ${mail} (${perfil})`, req.ip);
            res.status(201).json({ mensagem: `Conta de ${nome} criada.`, utilizadorId: r.insertId, senhaTemporaria: gerada ? senha : undefined });
        } catch (err) {
            if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ mensagem: 'Já existe uma conta com este e-mail.' });
            console.error('[ERRO] Criar utilizador:', err);
            res.status(500).json({ mensagem: 'Erro ao criar a conta.' });
        }
    });

    app.patch('/api/utilizadores/:id', ...soAdmin, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id), b = req.body || {};
        const sets = [], vals = [];
        if (b.nome !== undefined) {
            const n = String(b.nome || '').trim();
            if (n.length < 3) return res.status(400).json({ mensagem: 'Indique o nome completo.' });
            sets.push('nome = ?'); vals.push(n);
        }
        if (b.telefone !== undefined) { sets.push('telefone = ?'); vals.push(String(b.telefone || '').trim() || null); }
        if (b.perfil !== undefined) {
            const p = perfilDaBd(b.perfil);
            if (!p) return res.status(400).json({ mensagem: 'Perfil inválido.' });
            if (id === req.user.id && p !== PERFIS.ADMIN) return res.status(409).json({ mensagem: 'Não pode retirar a si próprio o perfil de Administrador.' });
            sets.push('perfil = ?'); vals.push(PERFIL_PARA_BD[p]);
        }
        if (b.estado !== undefined) {
            const e = String(b.estado || '').toUpperCase();
            if (!['ATIVO', 'BLOQUEADO'].includes(e)) return res.status(400).json({ mensagem: 'Estado inválido: ATIVO ou BLOQUEADO.' });
            if (id === req.user.id && e !== 'ATIVO') return res.status(409).json({ mensagem: 'Não pode bloquear a sua própria conta.' });
            sets.push('estado = ?'); vals.push(e);
        }
        if (!sets.length) return res.status(400).json({ mensagem: 'Nada para actualizar.' });
        try {
            const [ex] = await db.execute('SELECT email FROM utilizadores WHERE id = ?', [id]);
            if (!ex[0]) return res.status(404).json({ mensagem: 'Conta não encontrada.' });
            await db.execute(`UPDATE utilizadores SET ${sets.join(', ')} WHERE id = ?`, [...vals, id]);
            if (b.estado !== undefined || b.perfil !== undefined) await terminarSessoes(db, ctx, id); // bloqueio/novo perfil valem já
            await auditoria.registarAtividade(db, req.user.id, `Conta ${ex[0].email} actualizada (${sets.map((s) => s.split(' ')[0]).join(', ')})`, req.ip);
            res.json({ mensagem: b.estado === 'BLOQUEADO' ? 'Conta bloqueada: a sessão foi terminada.' : 'Conta actualizada.' });
        } catch (err) {
            console.error('[ERRO] Actualizar utilizador:', err);
            res.status(500).json({ mensagem: 'Erro ao actualizar a conta.' });
        }
    });

    // Repor a palavra-passe: gera uma temporária (mostrada uma só vez ao Administrador) e termina as sessões da conta
    app.post('/api/utilizadores/:id/repor-senha', ...soAdmin, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id);
        try {
            const [ex] = await db.execute('SELECT email FROM utilizadores WHERE id = ?', [id]);
            if (!ex[0]) return res.status(404).json({ mensagem: 'Conta não encontrada.' });
            const senha = senhaTemporaria();
            await db.execute('UPDATE utilizadores SET password = ? WHERE id = ?', [await bcrypt.hash(senha, 12), id]);
            await terminarSessoes(db, ctx, id);
            await auditoria.registarAtividade(db, req.user.id, `Palavra-passe reposta: ${ex[0].email}`, req.ip);
            res.json({ mensagem: 'Palavra-passe reposta. Entregue-a ao utilizador: ele deve alterá-la depois de entrar.', senhaTemporaria: senha });
        } catch (err) {
            console.error('[ERRO] Repor palavra-passe:', err);
            res.status(500).json({ mensagem: 'Erro ao repor a palavra-passe.' });
        }
    });

    // Eliminar uma conta do pessoal. Não a própria nem o último Administrador activo.
    // Os registos que a pessoa fez (licenças, saídas, auditoria) ficam; passam a aparecer sem nome.
    app.delete('/api/utilizadores/:id', ...soAdmin, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id);
        if (id === Number(req.user.id)) return res.status(409).json({ mensagem: 'Não pode eliminar a sua própria conta.' });
        try {
            const [ex] = await db.execute('SELECT email, perfil FROM utilizadores WHERE id = ?', [id]);
            if (!ex[0]) return res.status(404).json({ mensagem: 'Conta não encontrada.' });
            if (perfilDaBd(ex[0].perfil) === PERFIS.ADMIN) {
                const [adm] = await db.execute("SELECT id, perfil FROM utilizadores WHERE estado = 'ATIVO' AND id <> ?", [id]);
                if (!adm.some((u) => perfilDaBd(u.perfil) === PERFIS.ADMIN)) return res.status(409).json({ mensagem: 'É o último Administrador activo: crie outro antes de eliminar esta conta.' });
            }
            await terminarSessoes(db, ctx, id);
            await db.execute('DELETE FROM utilizadores WHERE id = ?', [id]);
            await auditoria.registarAtividade(db, req.user.id, `Conta eliminada: ${ex[0].email}`, req.ip);
            res.json({ mensagem: 'Conta eliminada.' });
        } catch (err) {
            console.error('[ERRO] Eliminar utilizador:', err);
            res.status(500).json({ mensagem: 'Erro ao eliminar a conta.' });
        }
    });

    // Eliminar um registo de notificação (por exemplo, um aviso repetido ou de teste)
    app.delete('/api/notificacoes/:id', verificarToken, exigirPerfil(...require('../rules').PERFIS_CADASTRO), async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        try {
            const [ex] = await db.execute('SELECT id, tipo, destino FROM notificacoes WHERE id = ?', [Number(req.params.id)]);
            if (!ex[0]) return res.status(404).json({ mensagem: 'Notificação não encontrada.' });
            await db.execute('DELETE FROM notificacoes WHERE id = ?', [ex[0].id]);
            await auditoria.registarAtividade(db, req.user.id, `Registo de notificação eliminado (#${ex[0].id}, ${ex[0].tipo}${ex[0].destino ? ` → ${ex[0].destino}` : ''})`, req.ip);
            res.json({ mensagem: 'Notificação eliminada.' });
        } catch (err) {
            console.error('[ERRO] Eliminar notificação:', err);
            res.status(500).json({ mensagem: 'Erro ao eliminar a notificação.' });
        }
    });

    // Envia um e-mail de teste ao e-mail da conta do Administrador (confirma a configuração SMTP)
    app.post('/api/admin/testar-email', ...soAdmin, async (req, res) => {
        try {
            const [rows] = await db.execute('SELECT email FROM utilizadores WHERE id = ?', [req.user.id]);
            const r = await email.notificar('TESTE', rows[0] && rows[0].email, {});
            res.status(r.enviado ? 200 : 502).json({ mensagem: r.enviado ? `E-mail de teste enviado para ${rows[0].email}.` : `Não foi possível enviar: ${r.motivo}`, enviado: r.enviado });
        } catch (err) {
            console.error('[ERRO] Teste de e-mail:', err);
            res.status(500).json({ mensagem: 'Erro ao testar o e-mail.' });
        }
    });
}

module.exports = { registar };