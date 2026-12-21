// authMiddleware.js — sessão (JWT), estado da conta e controlo de perfis
const jwt = require('jsonwebtoken');
const { obterJwtSecret } = require('../env');
const db = require('../config/db');

// Identificador deste arranque do servidor. Vai dentro de cada token: quando o servidor é reiniciado,
// os tokens antigos deixam de valer e toda a gente volta à página de entrada para iniciar sessão.
// No alojamento grátis o servidor adormece e volta a arrancar: com SESSAO_CONTINUA=true as sessões mantêm-se (até 8 horas).
const ARRANQUE = process.env.SESSAO_CONTINUA === 'true' ? 'continua' : require('crypto').randomBytes(8).toString('hex');
const JWT_SECRET = obterJwtSecret(); // sem valor por omissão: o servidor não arranca com segredo fraco

// Um JWT sozinho vale até expirar. Para a DPTC poder bloquear uma conta, ou o utilizador terminar a sessão, cada pedido
// confirma na base de dados que a conta continua ATIVA e que o token ainda é a "versão" actual (utilizadores.token_versao,
// aumentada no logout e na mudança de palavra-passe). A resposta é guardada 15 s em memória para não pesar na base de dados.
const TTL_MS = 15 * 1000;
const cache = new Map();

async function estadoDaConta(id) {
    const c = cache.get(id);
    if (c && c.ate > Date.now()) return c.v;
    const [rows] = await db.execute('SELECT estado, perfil, token_versao FROM utilizadores WHERE id = ?', [id]);
    const v = rows[0] ? { estado: String(rows[0].estado || 'ATIVO').toUpperCase(), versao: Number(rows[0].token_versao || 0) } : null;
    cache.set(id, { v, ate: Date.now() + TTL_MS });
    if (cache.size > 5000) cache.clear();
    return v;
}
const invalidarConta = (id) => { cache.delete(id); };

// true se o utilizador do token existe, está ATIVO e o token não foi revogado
async function sessaoValida(payload) {
    if (!payload || !payload.id || payload.a !== ARRANQUE) return false;
    const c = await estadoDaConta(payload.id);
    return !!c && c.estado === 'ATIVO' && Number(payload.v || 0) === c.versao;
}

function verificarToken(req, res, next) {
    const cabecalho = req.headers['authorization'] || '';
    const [tipo, token] = cabecalho.split(' ');

    if (tipo !== 'Bearer' || !token) {
        return res.status(401).json({ mensagem: 'Acesso negado. Inicie sessão para continuar.' });
    }
    let payload;
    try {
        payload = jwt.verify(token, JWT_SECRET);
    } catch (err) {
        return res.status(401).json({ mensagem: 'Sessão expirada ou inválida. Inicie sessão novamente.' });
    }
    sessaoValida(payload).then((ok) => {
        if (!ok) return res.status(401).json({ mensagem: 'A sua sessão terminou ou a conta foi desativada. Inicie sessão novamente.' });
        req.user = payload;
        next();
    }).catch((e) => {
        console.error('[ERRO] Verificação da sessão:', e.message);
        res.status(503).json({ mensagem: 'Serviço temporariamente indisponível.' });
    });
}

// exigirPerfil('Administrador', 'Funcionário de Licenciamento') — o Administrador passa sempre que ADMIN/Administrador esteja na lista
function exigirPerfil(...perfisPermitidos) {
    const permitidos = perfisPermitidos.map((p) => String(p).toUpperCase());
    return (req, res, next) => {
        const perfil = String(req.user?.perfil || '').toUpperCase();
        if (!perfil) return res.status(403).json({ mensagem: 'Acesso proibido.' });
        const ehAdmin = perfil === 'ADMIN' || perfil === 'ADMINISTRADOR';
        const ok = permitidos.includes(perfil) || (ehAdmin && (permitidos.includes('ADMIN') || permitidos.includes('ADMINISTRADOR')));
        if (!ok) return res.status(403).json({ mensagem: 'Não tem permissão para esta funcionalidade.' });
        next();
    };
}

verificarToken.exigirPerfil = exigirPerfil;
verificarToken.JWT_SECRET = JWT_SECRET;
verificarToken.sessaoValida = sessaoValida;
verificarToken.ARRANQUE = ARRANQUE;
verificarToken.invalidarConta = invalidarConta;
module.exports = verificarToken;