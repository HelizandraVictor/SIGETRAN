// atividadeRoutes.js — registo de actividade (auditoria: quem fez o quê e quando)
const { PERFIS_STAFF, PERFIS } = require('../rules');

function registar(app, { db, verificarToken, exigirPerfil }) {
    app.get('/api/admin/atividades', verificarToken, exigirPerfil(...PERFIS_STAFF), async (req, res) => {
        try {
            // O Administrador vê a actividade de todos; o Funcionário e o Director vêem só a sua
            const todos = req.user.perfil === PERFIS.ADMIN;
            const [rows] = await db.execute(
                `SELECT a.id, a.mensagem, a.ip_origem, a.data_hora, a.utilizador_id, u.nome AS utilizador
                 FROM atividades_log a LEFT JOIN utilizadores u ON a.utilizador_id = u.id
                 ${todos ? '' : 'WHERE a.utilizador_id = ?'} ORDER BY a.id DESC LIMIT ${todos ? 500 : 200}`,
                todos ? [] : [req.user.id]
            );
            res.json(rows);
        } catch (err) {
            console.error('[ERRO] Atividades:', err);
            res.status(500).json({ mensagem: 'Erro ao obter a atividade.' });
        }
    });

    // Apagar UMA entrada: o Funcionário e o Director só apagam as suas; o Administrador apaga qualquer uma.
    app.delete('/api/admin/atividades/:id', verificarToken, exigirPerfil(...PERFIS_STAFF), async (req, res) => {
        try {
            const todos = req.user.perfil === PERFIS.ADMIN;
            const [r] = await db.execute(`DELETE FROM atividades_log WHERE id = ?${todos ? '' : ' AND utilizador_id = ?'}`,
                todos ? [req.params.id] : [req.params.id, req.user.id]);
            if (!r.affectedRows) return res.status(404).json({ mensagem: 'Registo não encontrado ou não pertence à sua conta.' });
            res.json({ mensagem: 'Registo eliminado.' });
        } catch (err) {
            console.error('[ERRO] Eliminar atividade:', err);
            res.status(500).json({ mensagem: 'Erro ao eliminar o registo.' });
        }
    });

    // Limpar a actividade: o Administrador limpa o registo de todos (fica uma linha a dizer quem limpou);
    // o Funcionário e o Director limpam apenas a actividade da sua própria conta.
    app.delete('/api/admin/atividades', verificarToken, exigirPerfil(...PERFIS_STAFF), async (req, res) => {
        try {
            if (req.user.perfil !== PERFIS.ADMIN) {
                const [r] = await db.execute('DELETE FROM atividades_log WHERE utilizador_id = ?', [req.user.id]);
                return res.json({ mensagem: 'A sua actividade foi limpa.', removidas: r.affectedRows ?? 0 });
            }
            const [r] = await db.execute('DELETE FROM atividades_log');
            await db.execute('INSERT INTO atividades_log (utilizador_id, mensagem, ip_origem) VALUES (?, ?, ?)',
                [req.user.id, `Registo de atividade limpo (${r.affectedRows ?? 0} entradas removidas)`, req.ip || null]);
            res.json({ mensagem: 'Atividade limpa.', removidas: r.affectedRows ?? 0 });
        } catch (err) {
            console.error('[ERRO] Limpar atividade:', err);
            res.status(500).json({ mensagem: 'Erro ao limpar a atividade.' });
        }
    });
}

module.exports = { registar };