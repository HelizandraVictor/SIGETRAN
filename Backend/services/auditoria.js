// auditoria.js — registo de atividade (atividades_log) e histórico de decisões (pareceres_tecnicos).
// Tudo é "melhor esforço": uma falha aqui nunca impede a operação principal.

async function registarAtividade(db, utilizadorId, mensagem, ip) {
    try {
        await db.execute('INSERT INTO atividades_log (utilizador_id, mensagem, ip_origem) VALUES (?, ?, ?)',
            [utilizadorId || null, String(mensagem).slice(0, 500), ip ? String(ip).slice(0, 45) : null]);
    } catch (e) { console.warn('[AVISO] Atividade não registada:', e.message); }
}

async function registarParecer(db, licencaId, tecnicoId, decisao, texto) {
    try {
        await db.execute('INSERT INTO pareceres_tecnicos (licenca_id, tecnico_id, decisao, parecer_texto) VALUES (?, ?, ?, ?)',
            [licencaId, tecnicoId || null, decisao, texto || null]);
    } catch (e) { console.warn('[AVISO] Parecer não registado:', e.message); }
}

module.exports = { registarAtividade, registarParecer };