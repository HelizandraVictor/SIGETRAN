// tempoReal.js — WebSocket autenticado (/ws?token=JWT): os painéis do pessoal da DPTC actualizam-se sem refresh
// (novas atribuições a aguardar o Director, decisões e qualquer alteração de dados). Ninguém sem sessão válida se liga.
const WebSocket = require('ws');
const jwt = require('jsonwebtoken');
const { PERFIS_STAFF } = require('../rules');

function criar(server, jwtSecret, validar) {
    const wss = new WebSocket.Server({ noServer: true });

    server.on('upgrade', (req, socket, head) => {
        let url;
        try { url = new URL(req.url, 'http://localhost'); } catch (_) { return socket.destroy(); }
        if (url.pathname !== '/ws') return socket.destroy();
        let user;
        try { user = jwt.verify(url.searchParams.get('token') || '', jwtSecret); }
        catch (_) { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return socket.destroy(); }
        const recusar = () => { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); socket.destroy(); };
        // a conta tem de continuar ativa e o token não pode ter sido revogado (logout / palavra-passe alterada)
        Promise.resolve(validar ? validar(user) : true).then((ok) => {
            if (!ok) return recusar();
            wss.handleUpgrade(req, socket, head, (ws) => { ws.user = user; wss.emit('connection', ws, req); });
        }).catch(recusar);
    });
    wss.on('connection', (ws) => { ws.on('error', () => {}); });

    function enviar(destino, pacote) {
        const msg = JSON.stringify(pacote);
        wss.clients.forEach((c) => { if (c.readyState === WebSocket.OPEN && destino(c.user)) c.send(msg); });
    }
    const ehStaff = (u) => require('../rules').PERFIS_LEITURA.includes(u.perfil);

    return {
        wss,
        novoPedido: ({ id, referencia }) => enviar(ehStaff, { tipo: 'NOVA_SUBMISSAO_LICENCA', dados: { id, referencia } }),
        decisao: ({ id, estado, referencia }) => enviar(ehStaff, { tipo: 'LICENCA_DECISAO', dados: { id, estado, referencia } }),
        // Aviso genérico "algo mudou" (sem dados): cada painel volta a pedir à API o que precisa
        mudanca: ({ recurso }) => enviar(ehStaff, { tipo: 'MUDANCA', dados: { recurso } }),
        desligar: (id) => wss.clients.forEach((c) => { if (c.user && c.user.id === id) c.terminate(); }),
        fechar: () => { wss.clients.forEach((c) => c.terminate()); wss.close(); }
    };
}

module.exports = { criar };