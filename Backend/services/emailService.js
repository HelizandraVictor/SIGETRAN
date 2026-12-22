// emailService.js — envio de e-mails. Nunca lança erros: devolve { enviado, motivo }.
// Dois modos: SMTP (nodemailer, ex.: Gmail) no computador da DPTC, ou API HTTPS do Brevo quando o servidor
// está num serviço que bloqueia as portas SMTP (ex.: Render gratuito). Com BREVO_API_KEY definido, usa o Brevo.
const nodemailer = require('nodemailer');

let transporte = null;
let injetado = null; // usado nos testes

const env = (k, def = '') => (process.env[k] || def).trim();
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const usaBrevo = () => !injetado && !!env('BREVO_API_KEY');
function configurado() { return !!injetado || (usaBrevo() && !!env('EMAIL_REMETENTE')) || !!(env('SMTP_USER') && env('SMTP_PASS')); }

async function enviarPorBrevo({ nome, remetente, para, assunto, texto, html }) {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': env('BREVO_API_KEY'), 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ sender: { name: nome, email: remetente }, to: [{ email: para }], subject: assunto, htmlContent: html, textContent: texto }),
        signal: AbortSignal.timeout(15000)
    });
    if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        const e = new Error(j.message || `Brevo respondeu ${r.status}`); e.code = `BREVO_${r.status}`; throw e;
    }
}

function obterTransporte() {
    if (injetado) return injetado;
    if (!transporte) {
        transporte = nodemailer.createTransport({
            host: env('SMTP_HOST', 'smtp.gmail.com'),
            port: parseInt(env('SMTP_PORT', '587'), 10),
            secure: env('SMTP_SECURE') === 'true',
            auth: { user: env('SMTP_USER'), pass: env('SMTP_PASS') },
            connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 15000
        });
    }
    return transporte;
}

const contactoDptc = () => ({
    nome: env('DPTC_NOME', 'Direcção Provincial dos Transportes e Comunicações de Cabo Delgado'),
    endereco: env('DPTC_ENDERECO', 'Pemba, Cabo Delgado'),
    telefone: env('DPTC_TELEFONE'),
    horario: env('DPTC_HORARIO')
});

// Moldura HTML comum. Opcionais: resumo (tabela rótulo/valor), destaque (caixa), passos (etapas) e despedida.
function moldura({ titulo, paragrafos, botao, rodape, resumo, destaque, passos, passosTitulo, despedida }) {
    const c = contactoDptc();
    const P = (t) => `<p style="font-size:15px;line-height:1.6;margin:0 0 12px">${esc(t).replace(/\n/g, '<br>')}</p>`;
    const corpo = paragrafos.map(P).join('');
    const tabela = resumo && resumo.length ? `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:6px 0 18px;border:1px solid #eadfce;border-radius:8px;overflow:hidden">
${resumo.map(([r, v], i) => `<tr style="background:${i % 2 ? '#fffdfa' : '#faf4ec'}"><td style="padding:10px 14px;font-size:13px;color:#7a6a5d;width:42%;border-bottom:1px solid #f0e6d8">${esc(r)}</td><td style="padding:10px 14px;font-size:14px;font-weight:bold;color:#2d2118;border-bottom:1px solid #f0e6d8">${esc(v)}</td></tr>`).join('')}
</table>` : '';
    const caixa = destaque ? `<div style="margin:0 0 18px;padding:14px 16px;border-left:4px solid #c28138;background:#fdf3e4;border-radius:6px;font-size:14px;line-height:1.55;color:#5b3a12">${esc(destaque).replace(/\n/g, '<br>')}</div>` : '';
    const etapas = passos && passos.length ? `<p style="font-size:13px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:#a0692c;margin:4px 0 10px">${esc(passosTitulo || 'Próximas etapas')}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:0 0 16px">${passos.map((e, i) => `<tr>
<td style="width:34px;vertical-align:top;padding:0 0 12px"><div style="width:26px;height:26px;border-radius:13px;text-align:center;line-height:26px;font-size:13px;font-weight:bold;${e.feito ? 'background:#1a7f4e;color:#fff' : 'background:#f1e7da;color:#7a5a3a'}">${e.feito ? '&#10003;' : i + 1}</div></td>
<td style="vertical-align:top;padding:2px 0 12px"><div style="font-size:14px;font-weight:bold;color:#2d2118">${esc(e.titulo)}</div><div style="font-size:13px;color:#7a6a5d;line-height:1.45">${esc(e.texto)}</div></td></tr>`).join('')}</table>` : '';
    const bt = botao ? `<p style="text-align:center;margin:20px 0 6px"><a href="${esc(botao.url)}" style="background:#c28138;color:#fff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:8px;display:inline-block">${esc(botao.texto)}</a></p>` : '';
    const fim = despedida ? `<div style="margin-top:18px">${P(despedida)}</div>` : '';
    return `<div style="font-family:Arial,sans-serif;background:#f6f1ea;padding:24px">
<div style="max-width:600px;margin:0 auto;background:#fff;border:1px solid #e6d9c8;border-radius:10px;overflow:hidden">
<div style="background:#4a2511;color:#fff;padding:18px 24px"><div style="font-size:20px;font-weight:bold">SIGETRAN</div><div style="color:#e0a35a;font-size:12px">${esc(c.nome)}</div></div>
<div style="padding:24px;color:#2d2118"><h2 style="margin:0 0 16px;color:#4a2511;font-size:18px">${esc(titulo)}</h2>${corpo}${tabela}${caixa}${etapas}${bt}${fim}</div>
<div style="padding:14px 24px;background:#faf6f0;color:#7a6a5d;font-size:12px">${rodape ? esc(rodape).replace(/\n/g, '<br>') + '<br>' : ''}Mensagem automática do Portal SIGETRAN. Não responda a este e-mail.</div>
</div></div>`;
}

// Versão em texto simples (leitores de e-mail sem HTML) com os mesmos blocos
function textoSimples(m) {
    const partes = [...m.paragrafos];
    if (m.resumo && m.resumo.length) partes.push(m.resumo.map(([r, v]) => `${r}: ${v}`).join('\n'));
    if (m.destaque) partes.push(m.destaque);
    if (m.passos && m.passos.length) partes.push(`${m.passosTitulo || 'Próximas etapas'}:\n` + m.passos.map((e, i) => `${e.feito ? '[x]' : `${i + 1}.`} ${e.titulo} — ${e.texto}`).join('\n'));
    if (m.botao) partes.push(`${m.botao.texto}: ${m.botao.url}`);
    if (m.despedida) partes.push(m.despedida);
    if (m.rodape) partes.push(m.rodape);
    return partes.join('\n\n');
}

// ---------- Modelos de mensagem ----------
function blocoContacto() {
    const c = contactoDptc();
    const partes = [`Direcção Provincial dos Transportes e Comunicações (DPTC) — ${c.endereco}`];
    if (c.telefone) partes.push(`Telefone: ${c.telefone}`);
    if (c.horario) partes.push(`Horário de atendimento: ${c.horario}`);
    return partes.join('\n');
}

// Destinatários: os TRANSPORTADORES (e-mail da ficha, se existir) e o pessoal (recuperação da palavra-passe).
// Sistema interno: não há portal para o transportador — os e-mails indicam que deve dirigir-se à DPTC.
const ASSINATURA = 'Com os melhores cumprimentos,\nDepartamento de Licenciamento — DPTC Cabo Delgado';
const dadosLicenca = (d) => [
    d.numeroOficial && ['Número da licença', d.numeroOficial],
    ['Referência interna', d.referencia],
    d.tipoLicenca && ['Tipo de licença', d.tipoLicenca],
    d.matricula && ['Veículo', d.matricula],
    d.rota && ['Rota', d.rota],
    d.validade && ['Válida até', d.validade]
].filter(Boolean);

const modelos = {
    // A licença está pronta: o transportador pode levantá-la na DPTC
    licencaDisponivel: (d) => ({
        assunto: `SIGETRAN — A sua licença está disponível para levantamento${d.numeroOficial ? ` (N.º ${d.numeroOficial})` : ''}`,
        titulo: 'A sua licença está disponível',
        paragrafos: [`Caro(a) ${d.nome},`, `A Direcção Provincial dos Transportes e Comunicações de Cabo Delgado informa que a sua licença de transporte${d.renovacao ? ' (renovação)' : ''} está pronta.`],
        resumo: dadosLicenca(d),
        destaque: 'Dirija-se à DPTC para levantar a licença, ou contacte-nos pelos contactos abaixo. Traga o seu documento de identificação (ou uma procuração, se for outra pessoa a levantar).',
        despedida: ASSINATURA,
        rodape: blocoContacto()
    }),
    // A licença foi registada e está a ser preparada: o transportador fica a saber em que ponto está
    licencaEmPreparacao: (d) => ({
        assunto: `SIGETRAN — O seu pedido de licença está em análise${d.numeroOficial ? ` (N.º ${d.numeroOficial})` : ''}`,
        titulo: 'O seu pedido de licença está em análise',
        paragrafos: [`Caro(a) ${d.nome},`,
            `Recebemos o seu pedido de licença de transporte${d.renovacao ? ' (renovação)' : ''} e o pedido já está em análise na Direcção Provincial dos Transportes e Comunicações de Cabo Delgado.`,
            'Não precisa de se deslocar à DPTC neste momento. Enviar-lhe-emos uma nova mensagem assim que a licença estiver pronta para levantamento.'],
        resumo: dadosLicenca(d),
        passosTitulo: 'Estado do seu pedido',
        passos: [
            { titulo: 'Pedido registado', texto: 'Recebemos o seu pedido e a documentação associada.', feito: true },
            { titulo: 'Aprovação', texto: 'Parecer do Chefe do Departamento dos Transportes e Segurança e despacho do Director Provincial (prazo máximo: 48 horas).', feito: false },
            { titulo: 'Pronta para levantamento', texto: 'Será avisado(a) por e-mail.', feito: false },
            { titulo: 'Levantamento na DPTC', texto: 'Traga o seu documento de identificação.', feito: false }
        ],
        despedida: ASSINATURA,
        rodape: blocoContacto()
    }),
    licencaExpirada: (d) => ({
        assunto: `SIGETRAN — A sua licença ${d.numeroOficial || d.referencia} expirou`, titulo: 'A sua licença expirou',
        paragrafos: [`Caro(a) ${d.nome},`, `A licença ${d.numeroOficial || d.referencia}${d.matricula ? ` (veículo ${d.matricula})` : ''} expirou em ${d.validade}. O veículo deixa de estar autorizado na rota até à renovação.`],
        destaque: 'Para renovar, dirija-se à DPTC com a inspecção e o seguro do veículo em dia.',
        despedida: ASSINATURA,
        rodape: blocoContacto()
    }),
    licencaAExpirar: (d) => ({
        assunto: `SIGETRAN — A sua licença ${d.referencia} está a expirar`, titulo: 'A sua licença está a expirar',
        paragrafos: [`Caro(a) ${d.nome},`, `A licença ${d.referencia}${d.matricula ? ` (veículo ${d.matricula})` : ''} termina em ${d.validade}${typeof d.dias === 'number' ? ` — faltam ${d.dias} dia(s)` : ''}.`],
        destaque: 'Para a renovar, dirija-se à DPTC com a inspeção e o seguro do veículo em dia.',
        despedida: ASSINATURA,
        rodape: blocoContacto()
    }),
    // O pedido foi indeferido (não autorizado na aprovação)
    licencaIndeferida: (d) => ({
        assunto: `SIGETRAN — O seu pedido de licença${d.numeroOficial ? ` (N.º ${d.numeroOficial})` : ''} foi indeferido`, titulo: 'O seu pedido foi indeferido',
        paragrafos: [`Caro(a) ${d.nome},`, `A Direcção Provincial dos Transportes e Comunicações de Cabo Delgado informa que o seu pedido de licença de transporte${d.renovacao ? ' (renovação)' : ''} não foi autorizado.`],
        resumo: dadosLicenca(d),
        destaque: d.motivo ? `Motivo: ${d.motivo}` : null,
        despedida: `Pode apresentar um novo pedido depois de resolver o motivo indicado. Para esclarecimentos, dirija-se à DPTC.\n\n${ASSINATURA}`,
        rodape: blocoContacto()
    }),
    licencaAnulada: (d) => ({
        assunto: `SIGETRAN — Licença ${d.numeroOficial || d.referencia} anulada`, titulo: 'A sua licença foi anulada',
        paragrafos: [`Caro(a) ${d.nome},`, 'Informamos que a DPTC anulou a licença indicada abaixo. A partir desta data o veículo deixa de estar autorizado nesta rota.'],
        resumo: dadosLicenca(d),
        destaque: (d.motivo || d.parecer) ? `Motivo: ${d.motivo || d.parecer}` : null,
        despedida: `Para esclarecimentos, dirija-se à DPTC.\n\n${ASSINATURA}`,
        rodape: blocoContacto()
    }),
    redefinirSenha: (d) => ({
        assunto: `SIGETRAN — Código para redefinir a palavra-passe: ${d.codigo}`, titulo: 'Redefinir a palavra-passe',
        paragrafos: [`Estimado(a) ${d.nome},`, `Recebemos um pedido para redefinir a palavra-passe da sua conta. O código é:\n\n${d.codigo}`, `É válido durante ${d.minutos} minutos. Se não fez este pedido, ignore esta mensagem: a sua palavra-passe não será alterada.`]
    }),
    teste: () => ({ assunto: 'SIGETRAN — Teste de envio de e-mail', titulo: 'Configuração de e-mail OK', paragrafos: ['Se está a ler esta mensagem, o envio de e-mails do SIGETRAN está a funcionar.'] })
};

async function enviar(para, modelo, dados = {}) {
    if (!para || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(para))) return { enviado: false, motivo: 'Endereço de e-mail em falta ou inválido.' };
    if (!configurado()) return { enviado: false, motivo: 'E-mail não configurado (defina SMTP_USER e SMTP_PASS, ou BREVO_API_KEY e EMAIL_REMETENTE).' };
    const m = modelos[modelo](dados);
    const nome = env('SMTP_FROM_NAME', 'DPTC Cabo Delgado - SIGETRAN');
    try {
        if (usaBrevo()) {
            await enviarPorBrevo({ nome, remetente: env('EMAIL_REMETENTE'), para, assunto: m.assunto, texto: textoSimples(m), html: moldura(m) });
        } else {
            const remetente = env('SMTP_FROM') || env('SMTP_USER') || 'nao-responder@sigetran.gov.mz';
            await obterTransporte().sendMail({ from: `"${nome}" <${remetente}>`, to: para, subject: m.assunto, text: textoSimples(m), html: moldura(m) });
        }
        console.log(`[EMAIL] "${m.assunto}" enviado para ${para}`);
        return { enviado: true };
    } catch (err) {
        console.error('[EMAIL ERRO]', err.message);
        return { enviado: false, motivo: `Falha no envio: ${err.message}${err.code ? ` (${err.code})` : ''}`.slice(0, 250) };
    }
}

const MODELO_DE = { DISPONIVEL: 'licencaDisponivel', EM_PREPARACAO: 'licencaEmPreparacao', EXPIRA: 'licencaAExpirar', EXPIRADA: 'licencaExpirada', ANULADA: 'licencaAnulada', INDEFERIDA: 'licencaIndeferida', REDEFINICAO: 'redefinirSenha', TESTE: 'teste' };
const notificar = (tipo, para, dados) => enviar(para, MODELO_DE[tipo] || tipo, dados);

const modo = () => !configurado() ? null : usaBrevo() ? `Brevo (remetente ${env('EMAIL_REMETENTE')})` : `SMTP (${env('SMTP_HOST', 'smtp.gmail.com')})`;

module.exports = { modo, enviar, notificar, configurado, modelos, _definirTransporter: (t) => { injetado = t; } };