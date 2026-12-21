// authRoutes.js — início/fim de sessão do pessoal da DPTC, recuperação e alteração da palavra-passe
// (sistema de uso interno: não há registo público; as contas são criadas pelo Administrador)
const crypto = require('crypto');
const auditoria = require('../services/auditoria');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { JWT_SECRET, ARRANQUE } = require('../middleware/authMiddleware');
const { perfilDaBd, PERFIL_PARA_BD, PERFIS } = require('../rules');
const emailSvc = require('../services/emailService');

const senhaAceitavel = (v) => { const t = String(v || ''); return t.length >= 8 && t.length <= 128 && /[A-Za-z]/.test(t) && /\d/.test(t); };

// ---- Limite de tentativas de login (por IP + utilizador) ----
const tentativas = new Map();
const MAX_TENTATIVAS = 8;
const JANELA_MS = 15 * 60 * 1000;
const bloqueado = (chave) => {
    const r = tentativas.get(chave);
    if (!r) return false;
    if (Date.now() - r.inicio > JANELA_MS) { tentativas.delete(chave); return false; }
    return r.contagem >= MAX_TENTATIVAS;
};
const falhou = (chave) => {
    const r = tentativas.get(chave);
    if (!r || Date.now() - r.inicio > JANELA_MS) tentativas.set(chave, { contagem: 1, inicio: Date.now() });
    else r.contagem += 1;
};

// ---- Código de 6 dígitos para recuperar a palavra-passe ----
const VALIDADE_CODIGO_MIN = 15;
const MAX_TENTATIVAS_CODIGO = 5;
const INTERVALO_REENVIO_MS = 60 * 1000;
const ultimoEnvio = new Map(); // e-mail → instante do último código enviado
const novoCodigo = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const hashCodigo = (email, codigo, fim = 'REDEFINIR') => crypto.createHmac('sha256', JWT_SECRET).update(`${fim}|${email}|${codigo}`).digest('hex');
const iguais = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function registar(app, ctx) {
    const { db } = ctx;
    // ---- Recuperar a palavra-passe: 1) pedir código por e-mail  2) código + nova palavra-passe ----
    app.post('/api/auth/recuperar-senha', async (req, res) => {
        const emailLimpo = String(req.body?.email || '').trim().toLowerCase();
        if (!emailLimpo || !emailLimpo.includes('@')) return res.status(400).json({ mensagem: 'Indique o e-mail da sua conta.' });
        if (!emailSvc.configurado()) return res.status(503).json({ mensagem: 'A recuperação por e-mail não está disponível neste momento. Contacte a DPTC.' });
        const generico = { mensagem: 'Se existir uma conta com este e-mail, enviámos um código de 6 dígitos.' };
        const chave = `reset|${emailLimpo}`;
        if (Date.now() - (ultimoEnvio.get(chave) || 0) < INTERVALO_REENVIO_MS) return res.status(429).json({ mensagem: 'Aguarde um minuto antes de pedir novo código.' });
        ultimoEnvio.set(chave, Date.now());
        try {
            const [rows] = await db.execute('SELECT id, nome, estado FROM utilizadores WHERE LOWER(email) = ?', [emailLimpo]);
            const u = rows[0];
            if (!u || (u.estado && String(u.estado).toUpperCase() !== 'ATIVO')) return res.json(generico);
            const codigo = novoCodigo();
            await db.execute('UPDATE utilizadores SET codigo_verificacao = ?, codigo_expira = ?, codigo_tentativas = 0 WHERE id = ?',
                [hashCodigo(emailLimpo, codigo), new Date(Date.now() + VALIDADE_CODIGO_MIN * 60000), u.id]);
            await auditoria.registarAtividade(db, u.id, `Pedido de recuperação de palavra-passe: ${emailLimpo}`, req.ip);
            await emailSvc.notificar('REDEFINICAO', emailLimpo, { nome: u.nome, codigo, minutos: VALIDADE_CODIGO_MIN });
            res.json(generico);
        } catch (err) {
            console.error('[ERRO] Recuperar palavra-passe:', err);
            res.status(500).json({ mensagem: 'Erro interno ao processar o pedido.' });
        }
    });

    app.post('/api/auth/redefinir-senha', async (req, res) => {
        const emailLimpo = String(req.body?.email || '').trim().toLowerCase();
        const codigo = String(req.body?.codigo || '').replace(/\s/g, '');
        const nova = String(req.body?.password || '');
        if (!emailLimpo || !/^\d{6}$/.test(codigo)) return res.status(400).json({ mensagem: 'Indique o e-mail e o código de 6 dígitos.' });
        if (!senhaAceitavel(nova)) return res.status(400).json({ mensagem: 'A palavra-passe deve ter pelo menos 8 caracteres, com letras e números.' });
        try {
            const [rows] = await db.execute('SELECT id, codigo_verificacao, codigo_expira, codigo_tentativas FROM utilizadores WHERE LOWER(email) = ?', [emailLimpo]);
            const u = rows[0];
            const invalido = { mensagem: 'Código incorreto ou expirado. Peça um novo código.' };
            if (!u || !u.codigo_verificacao || !u.codigo_expira || new Date(u.codigo_expira) < new Date()) return res.status(400).json(invalido);
            if (Number(u.codigo_tentativas || 0) >= MAX_TENTATIVAS_CODIGO) return res.status(429).json({ mensagem: 'Demasiadas tentativas. Peça um novo código.' });
            if (!iguais(hashCodigo(emailLimpo, codigo), u.codigo_verificacao)) {
                await db.execute('UPDATE utilizadores SET codigo_tentativas = codigo_tentativas + 1 WHERE id = ?', [u.id]);
                return res.status(400).json(invalido);
            }
            const hash = await bcrypt.hash(nova, 12);
            await db.execute('UPDATE utilizadores SET password = ?, codigo_verificacao = NULL, codigo_expira = NULL, codigo_tentativas = 0 WHERE id = ?', [hash, u.id]);
            await terminarSessoes(db, ctx, u.id); // mudar a palavra-passe termina as sessões abertas
            await auditoria.registarAtividade(db, u.id, `Palavra-passe redefinida: ${emailLimpo}`, req.ip);
            res.json({ mensagem: 'Palavra-passe alterada com sucesso. Já pode iniciar sessão.' });
        } catch (err) {
            console.error('[ERRO] Redefinir palavra-passe:', err);
            res.status(500).json({ mensagem: 'Erro interno ao redefinir a palavra-passe.' });
        }
    });

    // Alterar a própria palavra-passe (o Administrador cria as contas com uma palavra-passe temporária)
    app.post('/api/auth/alterar-senha', ctx.verificarToken, async (req, res) => {
        const atual = String(req.body?.atual || ''), nova = String(req.body?.nova || '');
        if (!senhaAceitavel(nova)) return res.status(400).json({ mensagem: 'A nova palavra-passe deve ter pelo menos 8 caracteres, com letras e números.' });
        try {
            const [rows] = await db.execute('SELECT id, password FROM utilizadores WHERE id = ?', [req.user.id]);
            if (!rows[0] || !(await bcrypt.compare(atual, rows[0].password || ''))) return res.status(400).json({ mensagem: 'A palavra-passe actual não está correcta.' });
            await db.execute('UPDATE utilizadores SET password = ? WHERE id = ?', [await bcrypt.hash(nova, 12), req.user.id]);
            await terminarSessoes(db, ctx, req.user.id);
            await auditoria.registarAtividade(db, req.user.id, 'Alterou a própria palavra-passe', req.ip);
            res.json({ mensagem: 'Palavra-passe alterada. Inicie sessão novamente com a nova palavra-passe.' });
        } catch (err) {
            console.error('[ERRO] Alterar palavra-passe:', err);
            res.status(500).json({ mensagem: 'Erro interno ao alterar a palavra-passe.' });
        }
    });

    // Terminar sessão: revoga o token (e os restantes tokens da conta) e fecha as ligações em tempo real
    // Confirma se a sessão guardada no navegador ainda vale (deixa de valer quando o servidor é reiniciado)
    app.get('/api/auth/sessao', ctx.verificarToken, (req, res) => res.json({ ok: true, nome: req.user.nome, perfil: req.user.perfil }));

    app.post('/api/auth/logout', ctx.verificarToken, async (req, res) => {
        try { await terminarSessoes(db, ctx, req.user.id); res.json({ mensagem: 'Sessão terminada.' }); }
        catch (e) { console.error('[ERRO] Logout:', e.message); res.status(500).json({ mensagem: 'Não foi possível terminar a sessão.' }); }
    });

    app.post('/api/auth/login', async (req, res) => {
        const { username, password } = req.body || {};
        if (!username || !password) return res.status(400).json({ mensagem: 'Indique o seu e-mail e a palavra-passe.' });

        const termo = String(username).trim().toLowerCase();
        const chave = `${req.ip}|${termo}`;
        if (bloqueado(chave)) return res.status(429).json({ mensagem: 'Demasiadas tentativas falhadas. Tente novamente dentro de 15 minutos.' });

        try {
            // Com "@" a conta é encontrada pelo e-mail; sem "@" pelo nome de utilizador
            const [rows] = termo.includes('@')
                ? await db.execute('SELECT * FROM utilizadores WHERE LOWER(email) = ? LIMIT 1', [termo])
                : await db.execute('SELECT * FROM utilizadores WHERE LOWER(username) = ? LIMIT 1', [termo]);
            const u = rows[0];
            // Aceita também a palavra-passe sem espaços no início/fim (erro frequente ao copiar e colar)
            const ok = u ? (await bcrypt.compare(String(password), u.password || '')) || (String(password).trim() !== String(password) && await bcrypt.compare(String(password).trim(), u.password || '')) : false;
            if (!ok) { falhou(chave); return res.status(401).json({ mensagem: 'Credenciais inválidas.' }); }
            if (u.estado && String(u.estado).toUpperCase() !== 'ATIVO') {
                return res.status(403).json({ mensagem: 'Esta conta está inativa ou bloqueada. Contacte a DPTC.' });
            }
            tentativas.delete(chave);
            const perfil = perfilDaBd(u.perfil);
            // contas de operador da versão antiga (com portal) já não têm acesso: o sistema é só para o pessoal da DPTC
            if (!perfil) {
                console.warn(`[AVISO] Login recusado: a conta ${u.email} tem o perfil "${u.perfil}", que não é reconhecido.`);
                return res.status(403).json({ mensagem: 'Esta conta não tem um perfil válido. Peça ao Administrador para abrir Contas do pessoal e escolher o perfil da conta.' });
            }
            const token = jwt.sign({ id: u.id, perfil, nome: u.nome, v: Number(u.token_versao || 0), a: ARRANQUE }, JWT_SECRET, { expiresIn: '8h' });
            await auditoria.registarAtividade(db, u.id, `Início de sessão (${perfil})`, req.ip);
            res.json({
                token,
                user: { id: u.id, nome: u.nome, email: u.email, perfil, username: u.username || u.email }
            });
        } catch (err) {
            console.error('[ERRO] Login:', err);
            res.status(500).json({ mensagem: 'Erro interno ao iniciar sessão.' });
        }
    });
}

async function terminarSessoes(db, ctx, id) {
    await db.execute('UPDATE utilizadores SET token_versao = token_versao + 1 WHERE id = ?', [id]);
    if (ctx.verificarToken.invalidarConta) ctx.verificarToken.invalidarConta(id);
    if (ctx.tempoReal && ctx.tempoReal.desligar) ctx.tempoReal.desligar(id);
}

// Cria o Administrador no primeiro arranque (nunca altera uma conta existente)
async function criarAdminSeNaoExistir(db) {
    try {
        const email = (process.env.ADMIN_EMAIL || 'admin@sigetran.gov.mz').toLowerCase();
        const [existe] = await db.execute('SELECT id FROM utilizadores WHERE LOWER(email) = ?', [email]);
        if (existe.length) return console.log('[INFO] Conta de Administrador verificada.');

        const gerada = !process.env.ADMIN_PASSWORD;
        const pass = process.env.ADMIN_PASSWORD || crypto.randomBytes(12).toString('base64url');
        const hash = await bcrypt.hash(pass, 12);
        await db.execute(
            `INSERT INTO utilizadores (nome, username, email, password, perfil, estado) VALUES (?, 'admin', ?, ?, ?, 'ATIVO')`,
            ['Administrador do Sistema', email, hash, PERFIL_PARA_BD[PERFIS.ADMIN]]
        );
        console.log('[SUCESSO] Conta de Administrador criada:', email);
        if (gerada) console.log('[IMPORTANTE] Palavra-passe temporária do Administrador (guarde-a): ' + pass);
    } catch (err) {
        console.error('[ERRO] Falha ao criar o Administrador inicial:', err.message);
    }
}

module.exports = { registar, criarAdminSeNaoExistir, senhaAceitavel, terminarSessoes };