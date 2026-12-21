// transacao.js — transações MySQL e exclusão mútua.
//
// comTransacao(db, fn): abre uma ligação, executa fn(conn) dentro de BEGIN…COMMIT e faz ROLLBACK se algo falhar.
//   Dentro de fn, as leituras com "FOR UPDATE" bloqueiam a linha até ao COMMIT: um segundo pedido sobre a mesma linha
//   espera e, quando avança, já vê o resultado do primeiro (é assim que dois Directores não aprovam o mesmo pedido).
// ErroNegocio: erro previsto (HTTP 4xx) lançado de dentro da transação; provoca ROLLBACK e é devolvido ao utilizador.
// exclusivo(chave, fn): fila por chave dentro do processo Node (evita dois pedidos simultâneos do mesmo veículo).

class ErroNegocio extends Error {
    constructor(status, mensagem) { super(mensagem); this.status = status; }
}

// Se o MySQL cancelar a transacção por bloqueio mútuo (deadlock) ou espera excessiva, nada ficou gravado: repete-se até 4 vezes.
const REPETIVEIS = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);
async function comTransacao(db, fn, tentativas = 4) {
    for (let n = 1; ; n++) {
        try { return await umaTransacao(db, fn); }
        catch (e) {
            if (!REPETIVEIS.has(e && e.code) || n >= tentativas) throw e;
            await new Promise((ok) => setTimeout(ok, 20 * n + Math.random() * 60));
        }
    }
}

async function umaTransacao(db, fn) {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const resultado = await fn(conn);
        await conn.commit();
        return resultado;
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* a ligação pode já ter caído */ }
        throw e;
    } finally {
        conn.release();
    }
}

const filas = new Map();
function exclusivo(chave, fn) {
    const anterior = filas.get(chave) || Promise.resolve();
    const atual = anterior.catch(() => {}).then(fn);
    const marca = atual.catch(() => {});
    filas.set(chave, marca);
    marca.then(() => { if (filas.get(chave) === marca) filas.delete(chave); });
    return atual;
}

module.exports = { comTransacao, ErroNegocio, exclusivo };