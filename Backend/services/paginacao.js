// paginacao.js — paginação das listas da API.
//   GET /api/licencas?pagina=2&limite=50  → devolve só essa página; cabeçalhos X-Total-Count, X-Pagina, X-Limite
//   sem parâmetros                         → devolve tudo (até ao teto de segurança), como antes
const TETO = 5000, LIMITE_MAX = 200;

function paginar(req, res, linhas) {
    const total = linhas.length;
    res.setHeader('Access-Control-Expose-Headers', 'X-Total-Count, X-Pagina, X-Limite');
    res.setHeader('X-Total-Count', String(total));
    const lim = parseInt(req.query && req.query.limite, 10);
    if (!Number.isInteger(lim) || lim < 1) return linhas.slice(0, TETO);
    const limite = Math.min(lim, LIMITE_MAX);
    const pagina = Math.max(1, parseInt(req.query.pagina, 10) || 1);
    res.setHeader('X-Pagina', String(pagina)); res.setHeader('X-Limite', String(limite));
    return linhas.slice((pagina - 1) * limite, pagina * limite);
}

module.exports = { paginar };