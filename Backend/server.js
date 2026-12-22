// server.js — SIGETRAN (sistema de uso interno da DPTC Cabo Delgado)
require('./env');
const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const db = require('./config/db');
const rules = require('./rules');
const verificarToken = require('./middleware/authMiddleware');
const { migrar } = require('./migrations');
const tempoRealSvc = require('./services/tempoReal');
const { exigirPerfil } = verificarToken;

const app = express();
const server = http.createServer(app);
app.disable('x-powered-by');

const ORIGENS = (process.env.CORS_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000,http://localhost:5500,http://127.0.0.1:5500')
    .split(',').map((s) => s.trim()).filter(Boolean);
// Origens aceites: o próprio site (mesmo endereço do pedido, também atrás de proxy), localhost, QUALQUER endereço de rede local
// (192.168.x.x, 10.x.x.x, 172.16–31.x.x, nomes .local) — é assim que o telemóvel acede ao computador — e as origens do .env / PUBLIC_URL.
const REDE_LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|[a-z0-9-]+\.(local|lan|home|internal))$/i;
const PUBLICA = (() => { try { return process.env.PUBLIC_URL ? new URL(process.env.PUBLIC_URL).origin : null; } catch (_) { return null; } })();
app.use(cors((req, cb) => {
    const o = req.headers.origin;
    let ok = !o || ORIGENS.includes(o) || o === PUBLICA;
    if (!ok) {
        try {
            const u = new URL(o);
            const hosts = [req.headers.host, req.headers['x-forwarded-host']].filter(Boolean).map((h) => String(h).split(',')[0].trim().toLowerCase());
            ok = hosts.includes(u.host.toLowerCase()) || ((u.protocol === 'http:' || u.protocol === 'https:') && REDE_LOCAL.test(u.hostname));
        } catch (_) { /* origem inválida: recusa */ }
    }
    cb(ok ? null : new Error('Origem não permitida'), { origin: ok });
}));

// Atrás de um proxy (Nginx, Render, etc.) defina TRUST_PROXY=true para o IP real chegar ao limitador e ao HSTS.
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : process.env.TRUST_PROXY);

// Cabeçalhos de segurança. A CSP só deixa carregar recursos do próprio site, proíbe plugins,
// <base> alheio e a inclusão do site noutras páginas (clickjacking). "unsafe-inline" mantém-se porque as páginas têm scripts/estilos
// dentro do HTML; é uma limitação conhecida (ver README, "Limitações").
const CSP = [
    "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:", "img-src 'self' data: blob:", "connect-src 'self' ws: wss:",
    "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"
].join('; ');
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https') {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains'); // só com HTTPS
    }
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store'); // respostas da API nunca ficam em cache
    next();
});
// Limites de pedidos por IP
const { limitar } = require('./services/limitador');
app.use('/api', limitar({ nome: 'geral', janelaMs: 60 * 1000, max: 600 }));
app.use('/api/auth/recuperar-senha', limitar({ nome: 'codigos', janelaMs: 15 * 60 * 1000, max: 15, mensagem: 'Demasiados pedidos. Aguarde alguns minutos antes de tentar de novo.' }));
app.use('/api/auth/redefinir-senha', limitar({ nome: 'verificar', janelaMs: 15 * 60 * 1000, max: 30 }));
// JSON: até 100 KB por pedido
app.use(express.json({ limit: '100kb' }));

// Tempo real: depois de qualquer alteração bem-sucedida na API, avisa os painéis para recarregarem (sem refresh).
// Fica de fora o que não muda dados visíveis (login, logout, códigos, recuperação de palavra-passe).
const SEM_AVISO = /^\/api\/auth\//;
app.use('/api', (req, res, next) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) || SEM_AVISO.test(req.originalUrl)) return next();
    res.on('finish', () => {
        if (res.statusCode >= 400 || !module.exports.tempoReal) return;
        const recurso = (req.originalUrl.split('?')[0].split('/')[2] || '').toLowerCase(); // transportadores, veiculos, licencas, rotas, utilizadores…
        module.exports.tempoReal.mudanca({ recurso });
    });
    next();
});
// Ficheiros estáticos: compressão gzip para texto (HTML/CSS/JS/SVG) e cache para imagens e tipos de letra.
// HTML/CSS/JS revalidam sempre (ETag) para que uma actualização apareça logo; imagens ficam 30 dias no navegador.
const PUBLICO = path.join(__dirname, '..', 'public');
const zlib = require('zlib');
const fsPub = require('fs');
const COMPRIMIVEIS = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const cacheGzip = new Map();
app.use((req, res, next) => {
    if (req.method !== 'GET' || !/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return next();
    let rel = decodeURIComponent(req.path.split('?')[0]);
    if (rel.endsWith('/')) rel += 'index.html';
    const ext = path.extname(rel).toLowerCase();
    if (!COMPRIMIVEIS[ext]) return next();
    const ficheiro = path.normalize(path.join(PUBLICO, rel));
    if (!ficheiro.startsWith(PUBLICO + path.sep)) return next();
    fsPub.stat(ficheiro, (err, st) => {
        if (err || !st.isFile()) return next();
        const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}-gz"`;
        res.setHeader('ETag', etag);
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Vary', 'Accept-Encoding');
        if (req.headers['if-none-match'] === etag) return res.status(304).end();
        const enviar = (buf) => {
            res.setHeader('Content-Type', COMPRIMIVEIS[ext]);
            res.setHeader('Content-Encoding', 'gzip');
            res.setHeader('Content-Length', buf.length);
            res.end(buf);
        };
        const guardado = cacheGzip.get(ficheiro);
        if (guardado && guardado.etag === etag) return enviar(guardado.buf);
        fsPub.readFile(ficheiro, (e2, dados) => {
            if (e2) return next();
            zlib.gzip(dados, { level: 6 }, (e3, buf) => {
                if (e3) return next();
                cacheGzip.set(ficheiro, { etag, buf });
                enviar(buf);
            });
        });
    });
});
app.use(express.static(PUBLICO, {
    setHeaders: (res, ficheiro) => {
        if (/\.(webp|png|jpe?g|gif|ico|woff2?)$/i.test(ficheiro)) res.setHeader('Cache-Control', 'public, max-age=2592000');
        else res.setHeader('Cache-Control', 'no-cache');
    }
}));

const tempoReal = tempoRealSvc.criar(server, verificarToken.JWT_SECRET, verificarToken.sessaoValida);
const ctx = { db, verificarToken, exigirPerfil, tempoReal, ...rules };
const authRoutes = require('./routes/authRoutes');
const licencas = require('./routes/licencaRoutes');
authRoutes.registar(app, ctx);
require('./routes/transportadorRoutes').registar(app, ctx);
require('./routes/veiculoRoutes').registar(app, ctx);
require('./routes/rotaRoutes').registar(app, ctx);
licencas.registar(app, ctx);
require('./routes/adminRoutes').registar(app, ctx);
require('./routes/atividadeRoutes').registar(app, ctx);
require('./routes/relatorioRoutes').registar(app, ctx);
const copias = require('./routes/copiaRoutes');
copias.registar(app, ctx); // cópias de segurança (só o Administrador)

app.use('/api', (req, res) => res.status(404).json({ mensagem: 'Recurso não encontrado.' }));
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === 'entity.too.large') return res.status(413).json({ mensagem: 'Ficheiro ou pedido demasiado grande.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ mensagem: 'Pedido inválido.' });
    if (err.message === 'Origem não permitida') return res.status(403).json({ mensagem: err.message });
    console.error('[ERRO]', err);
    res.status(500).json({ mensagem: 'Erro interno do servidor.' });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
    server.listen(PORT, async () => {
        console.log(`[SIGETRAN] http://localhost:${PORT}  (tempo real em ws://localhost:${PORT}/ws)`);
        { const m = require('./services/emailService').modo(); console.log(m ? `[EMAIL] Envio configurado por ${m}.` : '[EMAIL] E-mail NÃO configurado (SMTP_USER/SMTP_PASS, ou BREVO_API_KEY e EMAIL_REMETENTE): as notificações não serão enviadas.'); }
        try {
            await require('./criarBase')(); // cria a base de dados na primeira instalação
            await migrar(db);
            await authRoutes.criarAdminSeNaoExistir(db);
            await licencas.completarLicencasSemNumero(db);
            const manutencao = async () => { await licencas.expirarLicencas(db); await licencas.avisarExpiracoes(db); await copias.copiaAutomatica(db); };
            await manutencao();
            setInterval(manutencao, 3600 * 1000).unref();
        } catch (e) { console.error('[ERRO] Arranque da base de dados:', e.message); }
    });
}
module.exports = app;
module.exports.server = server;
module.exports.tempoReal = tempoReal;