// limitador.js — limite de pedidos por IP (janela fixa, em memória).
// limitar({ nome, janelaMs, max }) devolve um middleware Express: acima de "max" pedidos na janela responde 429 com Retry-After.
// Os valores estão pensados para NÃO prejudicar utilizadores legítimos: em Moçambique muitos telemóveis partilham o mesmo IP (rede móvel),
// por isso o limite geral é largo e só os pontos sensíveis (registo, códigos por e-mail, validação pública) são apertados.
// Com varios processos/servidores seria preciso um armazém partilhado (Redis) — ver "Limitações" no README.
const contadores = new Map();

function limitar({ nome, janelaMs, max, mensagem }) {
    return (req, res, next) => {
        if (process.env.LIMITE_DESLIGADO === '1') return next();
        const chave = `${nome}|${req.ip}`;
        const agora = Date.now();
        let c = contadores.get(chave);
        if (!c || agora - c.inicio >= janelaMs) { c = { inicio: agora, n: 0 }; contadores.set(chave, c); }
        c.n += 1;
        if (c.n > max) {
            const espera = Math.max(1, Math.ceil((c.inicio + janelaMs - agora) / 1000));
            res.setHeader('Retry-After', String(espera));
            return res.status(429).json({ mensagem: mensagem || `Demasiados pedidos. Tente novamente dentro de ${Math.ceil(espera / 60)} minuto(s).` });
        }
        next();
    };
}

// limpeza periódica das janelas já terminadas
setInterval(() => { const agora = Date.now(); contadores.forEach((c, k) => { if (agora - c.inicio > 3600 * 1000) contadores.delete(k); }); }, 5 * 60 * 1000).unref();

module.exports = { limitar };