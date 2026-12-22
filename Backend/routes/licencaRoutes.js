// licencaRoutes.js — licenças de transporte (atribuição de uma rota a um veículo), registadas pela DPTC.
// Circuito da DPTC (prazo de 48 horas desde o registo até à decisão):
//   EM_PREPARACAO (em análise) → aprovação: parecer do Chefe do DTS + despacho do Director, registados pelo funcionário num só passo → AUTORIZADA
//   → DISPONIVEL (o transportador é notificado para a levantar) → ENTREGUE (levantada)
//   INDEFERIDA (não autorizada, com motivo) · EXPIRADA (automático) · RENOVADA · ANULADA (com motivo)
// Licenças antigas dos livros entram com o número que já têm (origem LIVRO).
const rules = require('../rules');
const { paginar } = require('../services/paginacao');
const { gerarLicencaPdf } = require('../services/pdfService');
const crypto = require('crypto');
const email = require('../services/emailService');
const auditoria = require('../services/auditoria');
const { comTransacao, ErroNegocio, exclusivo } = require('../services/transacao');

const {
    PERFIS_STAFF, PERFIS_LEITURA, PERFIS_CADASTRO, podeTransitar, formatarNumeroOficial, sequenciaDoNumero, SUFIXO_NUMERO, TRANSICOES,
    ESTADOS_VIGENTES, SQL_ESTADOS_VIGENTES, ESTADOS_EM_APROVACAO, ESTADOS_IMPRIMIVEIS, PRAZO_HORAS, normalizarEstado, normalizarTipoLicenca, normalizarTipoVeiculo, VEICULOS_POR_LICENCA,
    ROTULO_VEICULO, rotaAceitaLicenca, dia, dataValida, expirado, diasAte, calcularValidade, rotuloValidade
} = rules;

const ROTULO_ESTADO = { EM_PREPARACAO: 'Em análise (aguarda aprovação)', AUTORIZADA: 'Autorizada pelo Director', INDEFERIDA: 'Indeferida', DISPONIVEL: 'Disponível para levantamento', ENTREGUE: 'Entregue', EXPIRADA: 'Expirada', RENOVADA: 'Renovada (substituída)', ANULADA: 'Anulada' };
const gerarReferencia = () => `LIC-${new Date().getFullYear()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
const DIAS_RENOVACAO = 30; // renova-se nos últimos 30 dias de validade ou depois de expirar
const idValido = (v) => Number.isInteger(Number(v)) && Number(v) > 0;
const dataPt = (d) => (d ? dia(d).split('-').reverse().join('/') : '');
const hojeIso = () => dia(new Date());
const nomeRota = (r) => (r && r.origem ? `${r.codigo ? r.codigo + ' · ' : ''}${r.origem} – ${r.destino}` : '');
// Data e hora locais no formato do MySQL ('AAAA-MM-DD HH:MM:SS')
const dataHoraLocal = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
const paraData = (v) => { if (!v) return null; const d = v instanceof Date ? v : new Date(String(v).replace(' ', 'T')); return Number.isNaN(d.getTime()) ? null : d; };
const prazoNovo = () => dataHoraLocal(new Date(Date.now() + PRAZO_HORAS * 36e5));
const DIRECTOR = () => (process.env.DIRECTOR_PROVINCIAL || 'Nelson Victor Pereira').trim();
const txt = (v, n) => { const s = String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, n); return s || null; };

// Estado a mostrar: uma licença vigente cuja validade passou conta como EXPIRADA
function estadoEfetivo(l) {
    const e = normalizarEstado(l.estado);
    return ESTADOS_VIGENTES.includes(e) && l.validade && expirado(l.validade) ? 'EXPIRADA' : e;
}

const SQL_DETALHE = `SELECT l.*, t.nome AS transportador_nome, t.nuit AS transportador_nuit, t.tipo_pessoa, t.telefone AS transportador_telefone,
        t.email AS transportador_email, t.morada AS transportador_morada, t.distrito AS transportador_distrito, t.numero_processo AS transportador_dossier,
        v.matricula, v.tipo AS tipo_veiculo, v.marca, v.modelo, v.capacidade, v.carga_liquida, v.validade_inspecao, v.validade_seguro,
        r.codigo AS rota_codigo, r.origem AS rota_origem, r.destino AS rota_destino, r.tipo AS rota_tipo, r.trecho_registado,
        u.nome AS registado_por_nome, up.nome AS parecer_por_nome, ud.nome AS despacho_por_nome
    FROM licencas l
    LEFT JOIN transportadores t ON l.transportador_id = t.id
    LEFT JOIN veiculos v ON l.veiculo_id = v.id
    LEFT JOIN rotas r ON l.rota_id = r.id
    LEFT JOIN utilizadores u ON l.registado_por = u.id
    LEFT JOIN utilizadores up ON l.parecer_por = up.id
    LEFT JOIN utilizadores ud ON l.despacho_por = ud.id`;

// Prazo de 48 horas: limite, horas que faltam (negativo = atrasada) e se a decisão saiu a tempo
function prazoDe(l, estado) {
    if (l.origem === 'LIVRO') return { prazo_limite: null, horas_restantes: null, fora_prazo: false, prazo_cumprido: null };
    const limite = paraData(l.prazo_limite) || (paraData(l.data_pedido) ? new Date(paraData(l.data_pedido).getTime() + PRAZO_HORAS * 36e5) : null);
    if (!limite) return { prazo_limite: null, horas_restantes: null, fora_prazo: false, prazo_cumprido: null };
    const fim = paraData(l.concluido_em);
    const horas = ESTADOS_EM_APROVACAO.includes(estado) ? Math.round((limite.getTime() - Date.now()) / 36e5 * 10) / 10 : null;
    return {
        prazo_limite: dataHoraLocal(limite), horas_restantes: horas,
        fora_prazo: horas !== null && horas < 0,
        prazo_cumprido: fim ? fim.getTime() <= limite.getTime() : null
    };
}

function formatarLicenca(l) {
    const estado = estadoEfetivo(l);
    let ocasional = null; try { ocasional = l.dados_ocasional ? JSON.parse(l.dados_ocasional) : null; } catch (_) { /* dados antigos */ }
    const { dados_ocasional, prazo_limite, director_id, ...resto } = l;
    return {
        ...resto, estado, estado_rotulo: ROTULO_ESTADO[estado] || estado, ocasional, ...prazoDe(l, estado),
        data_despacho: dia(l.data_despacho) || null,
        rota_nome: l.rota_origem ? `${l.rota_origem} – ${l.rota_destino}` : null,
        carga_liquida: l.carga_liquida === null || l.carga_liquida === undefined ? null : Number(l.carga_liquida),
        validade: dia(l.validade) || null, data_emissao: dia(l.data_emissao) || null, data_entrega: dia(l.data_entrega) || null,
        validade_inspecao: dia(l.validade_inspecao) || null, validade_seguro: dia(l.validade_seguro) || null,
        dias_para_expirar: ESTADOS_VIGENTES.includes(estado) && l.validade ? diasAte(l.validade) : null
    };
}

// ---------- Notificações ao transportador (e-mail, se houver na ficha), registadas na tabela notificacoes ----------
async function guardarNotificacao(db, n) {
    try {
        await db.execute('INSERT INTO notificacoes (licenca_id, transportador_id, tipo, canal, destino, estado, detalhe, criado_por) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [n.licencaId || null, n.transportadorId || null, n.tipo, 'EMAIL', n.destino || null, n.estado, n.detalhe ? String(n.detalhe).slice(0, 255) : null, n.criadoPor || null]);
    } catch (e) { console.warn('[AVISO] Notificação não registada:', e.message); }
}
// Devolve { estado: 'ENVIADA' | 'FALHOU' | 'SEM_CONTACTO', destino, motivo, telefone }
async function notificarTransportador(db, licencaId, tipo, { criadoPor = null, extra = {} } = {}) {
    try {
        const [rows] = await db.execute(`${SQL_DETALHE} WHERE l.id = ?`, [licencaId]);
        const l = rows[0];
        if (!l) return { estado: 'FALHOU', motivo: 'Licença não encontrada.' };
        const base = { licencaId, transportadorId: l.transportador_id, tipo, criadoPor };
        if (!l.transportador_email) {
            const r = { estado: 'SEM_CONTACTO', telefone: l.transportador_telefone, motivo: `O transportador não tem e-mail na ficha${l.transportador_telefone ? `: contacte-o pelo telefone ${l.transportador_telefone}` : ''}.` };
            await guardarNotificacao(db, { ...base, estado: r.estado, detalhe: r.motivo, destino: l.transportador_telefone });
            return r;
        }
        const envio = email.notificar(tipo, l.transportador_email, {
            nome: l.transportador_nome, referencia: l.referencia, numeroOficial: l.numero_oficial, tipoLicenca: l.tipo_licenca, renovacao: l.tipo_pedido === 'PRORROGACAO',
            matricula: l.matricula, rota: nomeRota({ codigo: l.rota_codigo, origem: l.rota_origem, destino: l.rota_destino }), validade: dataPt(l.validade),
            dias: diasAte(l.validade), ...extra
        });
        // não deixar a resposta à espera de um servidor de e-mail lento (o envio continua em segundo plano)
        const limite = new Promise((ok) => setTimeout(() => ok({ enviado: false, motivo: 'O servidor de e-mail demorou a responder (o envio continua em segundo plano).' }), 10000));
        const r = await Promise.race([envio, limite]);
        const res = { estado: r.enviado ? 'ENVIADA' : 'FALHOU', destino: l.transportador_email, motivo: r.enviado ? null : r.motivo, telefone: l.transportador_telefone };
        await guardarNotificacao(db, { ...base, estado: res.estado, destino: res.destino, detalhe: res.motivo });
        if (r.enviado) { try { await db.execute('UPDATE licencas SET notificado_em = NOW() WHERE id = ?', [licencaId]); } catch (_) { /* opcional */ } }
        return res;
    } catch (e) {
        return { estado: 'FALHOU', motivo: e.message };
    }
}
const fraseNotificacao = (n) => (!n ? '' : n.estado === 'ENVIADA' ? ` O transportador foi notificado por e-mail (${n.destino}).`
    : n.estado === 'SEM_CONTACTO' ? ` ${n.motivo}` : ` ATENÇÃO: a notificação não foi enviada — ${n.motivo}`);

// Marca como EXPIRADA as licenças cuja validade terminou e avisa o transportador
async function expirarLicencas(db) {
    try {
        const [rows] = await db.execute(`SELECT id FROM licencas WHERE estado IN ${SQL_ESTADOS_VIGENTES} AND validade IS NOT NULL AND validade < CURDATE()`);
        if (!rows.length) return 0;
        await db.execute(`UPDATE licencas SET estado = 'EXPIRADA' WHERE estado IN ${SQL_ESTADOS_VIGENTES} AND validade IS NOT NULL AND validade < CURDATE()`);
        for (const l of rows) await notificarTransportador(db, l.id, 'EXPIRADA');
        console.log(`[INFO] ${rows.length} licença(s) marcada(s) como expirada(s).`);
        return rows.length;
    } catch (e) {
        console.warn('[AVISO] Não foi possível actualizar licenças expiradas:', e.message);
        return 0;
    }
}

// Aviso ao transportador 30 dias antes do fim (Ocasional: 2 dias). Uma vez por licença.
async function avisarExpiracoes(db) {
    try {
        const [rows] = await db.execute(
            `SELECT id, tipo_licenca, validade FROM licencas
             WHERE estado IN ('DISPONIVEL', 'ENTREGUE') AND validade IS NOT NULL AND aviso_expiracao_em IS NULL
               AND validade >= CURDATE() AND validade <= DATE_ADD(CURDATE(), INTERVAL 30 DAY)`);
        let n = 0;
        for (const l of rows) {
            const dias = diasAte(l.validade);
            if (dias === null || dias > (l.tipo_licenca === 'Transporte Ocasional' ? 2 : DIAS_RENOVACAO)) continue;
            const r = await notificarTransportador(db, l.id, 'EXPIRA');
            if (r.estado !== 'FALHOU') { n++; await db.execute('UPDATE licencas SET aviso_expiracao_em = NOW() WHERE id = ?', [l.id]); }
        }
        return n;
    } catch (e) {
        console.warn('[AVISO] Não foi possível enviar avisos de expiração:', e.message);
        return 0;
    }
}

// Número oficial seguinte. Chamar SEMPRE dentro de comTransacao (conn): o contador por tipo e ano é lido com FOR UPDATE,
// por isso dois registos simultâneos nunca recebem o mesmo número.
async function numeroOficialPara(conn, tipoLicenca) {
    const ano = new Date().getFullYear();
    const [nums] = await conn.execute('SELECT numero_oficial FROM licencas WHERE tipo_licenca = ? AND numero_oficial LIKE ?', [tipoLicenca, `%${SUFIXO_NUMERO}${ano}`]);
    const maior = nums.reduce((m, x) => Math.max(m, sequenciaDoNumero(x.numero_oficial)), 0);
    // Primeiro bloqueia a linha do contador; só a cria se ainda não existir (a primeira licença do ano). Se se fizesse o INSERT antes,
    // dois registos simultâneos ficavam à espera um do outro (deadlock) e um deles falhava.
    const lerContador = () => conn.execute('SELECT ultimo FROM contadores_licenca WHERE tipo = ? AND ano = ? FOR UPDATE', [tipoLicenca, ano]);
    let [c] = await lerContador();
    if (!c.length) {
        await conn.execute('INSERT IGNORE INTO contadores_licenca (tipo, ano, ultimo) VALUES (?, ?, ?)', [tipoLicenca, ano, maior]);
        [c] = await lerContador();
    }
    const proximo = Math.max(Number(c[0] ? c[0].ultimo : 0), maior) + 1;
    await conn.execute('UPDATE contadores_licenca SET ultimo = ? WHERE tipo = ? AND ano = ?', [proximo, tipoLicenca, ano]);
    return formatarNumeroOficial(proximo, ano);
}

// Licenças antigas (do tempo da aprovação pelo Director) podem estar em curso sem número oficial nem validade.
// Atribui o número seguinte da série e calcula a validade, para poderem ser impressas e entregues.
async function garantirNumero(conn, l) {
    if (l.numero_oficial && l.validade) return null;
    const numero = l.numero_oficial || await numeroOficialPara(conn, normalizarTipoLicenca(l.tipo_licenca) || l.tipo_licenca);
    const emissao = dia(l.data_emissao) || hojeIso();
    const validade = dia(l.validade) || calcularValidade(normalizarTipoLicenca(l.tipo_licenca) || l.tipo_licenca, new Date(`${emissao}T00:00:00`));
    await conn.execute('UPDATE licencas SET numero_oficial = ?, data_emissao = ?, validade = ? WHERE id = ?', [numero, emissao, validade, l.id]);
    Object.assign(l, { numero_oficial: numero, data_emissao: emissao, validade });
    return numero;
}
// No arranque: completa todas as licenças em curso que ainda não têm número
async function completarLicencasSemNumero(db) {
    const [ls] = await db.execute(`SELECT id, tipo_licenca, numero_oficial, data_emissao, validade FROM licencas WHERE estado IN ${SQL_ESTADOS_VIGENTES} AND (numero_oficial IS NULL OR numero_oficial = '' OR validade IS NULL) ORDER BY id`);
    let feitas = 0;
    for (const l of ls) {
        try {
            await comTransacao(db, async (conn) => {
                const n = await garantirNumero(conn, l);
                if (n) await registarHistorico(conn, l.id, null, 'EDITADA', `Número oficial ${n} atribuído (licença registada antes da versão actual)`).catch(() => {});  // o histórico não impede o número
            });
            feitas++;
        } catch (e) { console.warn(`[AVISO] Licença #${l.id} sem número:`, e.message); }
    }
    if (feitas) console.log(`[LICENÇAS] ${feitas} licença(s) antiga(s) receberam número oficial e validade.`);
    return feitas;
}

// O histórico nunca impede a operação principal: se a tabela for de uma versão antiga e recusar a linha,
// a mudança da licença continua e o problema fica escrito no terminal.
async function registarHistorico(db, licencaId, userId, evento, texto) {
    try {
        await db.execute('INSERT INTO pareceres_tecnicos (licenca_id, tecnico_id, decisao, parecer_texto) VALUES (?, ?, ?, ?)', [licencaId, userId, evento, texto || null]);
    } catch (e) {
        console.error(`[AVISO] Histórico da licença #${licencaId} (${evento}) não registado: ${e.message}`);
    }
}

// Valida transportador + veículo + rota + tipo. livro = licença antiga dos livros (entra tal como está registada)
async function validarAtribuicao(db, b, { livro = false } = {}) {
    const tipoLicenca = normalizarTipoLicenca(b.tipoLicenca);
    if (!idValido(b.transportadorId)) throw new ErroNegocio(400, 'Escolha o transportador.');
    if (!idValido(b.veiculoId)) throw new ErroNegocio(400, 'Escolha o veículo.');
    if (!idValido(b.rotaId)) throw new ErroNegocio(400, 'Escolha a rota.');
    if (!tipoLicenca) throw new ErroNegocio(400, 'Tipo de licença inválido.');

    const [ts] = await db.execute('SELECT id, nome, estado FROM transportadores WHERE id = ?', [Number(b.transportadorId)]);
    const t = ts[0];
    if (!t) throw new ErroNegocio(404, 'Transportador não encontrado.');
    if (!livro && String(t.estado).toUpperCase() !== 'ATIVO') throw new ErroNegocio(409, `O transportador ${t.nome} está inactivo.`);

    const [vs] = await db.execute('SELECT * FROM veiculos WHERE id = ?', [Number(b.veiculoId)]);
    const v = vs[0];
    if (!v) throw new ErroNegocio(404, 'Veículo não encontrado.');
    if (Number(v.transportador_id) !== Number(t.id)) throw new ErroNegocio(400, `O veículo ${v.matricula} não pertence a ${t.nome}.`);

    const [rs] = await db.execute('SELECT * FROM rotas WHERE id = ?', [Number(b.rotaId)]);
    const rota = rs[0];
    if (!rota) throw new ErroNegocio(404, 'Rota não encontrada.');
    if (!livro && String(rota.estado).toLowerCase() !== 'ativa') throw new ErroNegocio(409, `A rota ${rota.codigo} (${rota.origem} – ${rota.destino}) não está activa.`);

    const tipoVeiculo = normalizarTipoVeiculo(v.tipo);
    if (!VEICULOS_POR_LICENCA[tipoLicenca].includes(tipoVeiculo)) throw new ErroNegocio(400, `Um veículo do tipo ${ROTULO_VEICULO[tipoVeiculo] || v.tipo} não pode ter uma licença de "${tipoLicenca}".`);
    if (!rotaAceitaLicenca(rota.tipo, tipoLicenca)) throw new ErroNegocio(400, `A rota ${rota.codigo} é de ${rota.tipo} e não aceita licenças de "${tipoLicenca}".`);

    if (!livro) verificarDocumentos(v, tipoLicenca);
    return { t, v, rota, tipoLicenca };
}
function verificarDocumentos(v, tipoLicenca) {
    if (tipoLicenca === 'Transporte de Cargas' && !(Number(v.carga_liquida) > 0)) throw new ErroNegocio(400, `Falta a carga líquida (toneladas) do camião ${v.matricula}. Complete a ficha do veículo.`);
    if (!v.validade_inspecao || !v.validade_seguro) throw new ErroNegocio(400, `O veículo ${v.matricula} precisa da inspecção e do seguro registados na ficha.`);
    if (expirado(v.validade_inspecao)) throw new ErroNegocio(409, `A inspecção do veículo ${v.matricula} está vencida (${dataPt(v.validade_inspecao)}).`);
    if (expirado(v.validade_seguro)) throw new ErroNegocio(409, `O seguro do veículo ${v.matricula} está vencido (${dataPt(v.validade_seguro)}).`);
}

function lerOcasional(b) {
    const o = b.ocasional || {};
    const t = (v, n) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
    const d = {
        finalidade: t(o.finalidade, 200), participantes: t(o.participantes, 200),
        provincia: t(o.provincia, 80) || 'Cabo Delgado', distrito: t(o.distrito, 80) || 'Pemba',
        condutor: t(o.condutor, 120), cartaConducao: t(o.cartaConducao, 40)
    };
    const falta = [['distrito', 'o distrito de destino'], ['condutor', 'o nome do condutor'], ['cartaConducao', 'o n.º da carta de condução']].find(([k]) => d[k].length < 2);
    if (falta) throw new ErroNegocio(400, `Licença Ocasional: indique ${falta[1]}.`);
    return d;
}


// Apaga licenças e o que depende delas (histórico e notificações); as saídas ficam, sem a ligação à licença.
// Se uma renovação for apagada, a licença que ela substituiu volta a contar (deixa de estar RENOVADA).
async function apagarLicencas(conn, ids) {
    ids = [...new Set(ids.map(Number).filter(Boolean))];
    if (!ids.length) return 0;
    const marcas = ids.map(() => '?').join(', ');
    const [ls] = await conn.execute(`SELECT id, veiculo_id, numero_oficial, tipo_pedido FROM licencas WHERE id IN (${marcas})`, ids);
    await conn.execute(`DELETE FROM pareceres_tecnicos WHERE licenca_id IN (${marcas})`, ids);
    await conn.execute(`DELETE FROM notificacoes WHERE licenca_id IN (${marcas})`, ids);
    await conn.execute(`DELETE FROM licencas WHERE id IN (${marcas})`, ids);
    for (const l of ls.filter((x) => x.tipo_pedido === 'PRORROGACAO' && x.numero_oficial)) {
        const [ant] = await conn.execute("SELECT id FROM licencas WHERE veiculo_id = ? AND numero_oficial = ? AND estado = 'RENOVADA' ORDER BY id DESC LIMIT 1", [l.veiculo_id, l.numero_oficial]);
        if (ant[0]) await conn.execute("UPDATE licencas SET estado = 'ENTREGUE' WHERE id = ?", [ant[0].id]);
    }
    return ls.length;
}

function registar(app, { db, verificarToken, exigirPerfil }) {
    const staff = [verificarToken, exigirPerfil(...PERFIS_STAFF)];
    const leitura = [verificarToken, exigirPerfil(...PERFIS_LEITURA)];
    const cadastro = [verificarToken, exigirPerfil(...PERFIS_CADASTRO)];
    // registos simultâneos para o mesmo veículo são processados um de cada vez ("um veículo, uma licença" sem corridas)
    const umPorVeiculo = (req, res, next) => {
        const veiculo = Number(req.body && req.body.veiculoId) || `lic-${req.params.id}`;
        exclusivo(`veiculo:${veiculo}`, () => new Promise((resolve) => { res.once('finish', resolve); res.once('close', resolve); next(); }));
    };

    // Licença válida (não expirada) que o veículo já tenha
    async function licencaVigente(conn, veiculoId) {
        const [vig] = await conn.execute(`SELECT id, referencia, numero_oficial, validade, estado FROM licencas WHERE veiculo_id = ? AND estado IN ${SQL_ESTADOS_VIGENTES} ORDER BY id DESC`, [veiculoId]);
        return vig.find((x) => !x.validade || !expirado(x.validade)) || null;
    }
    async function verificarLimiteRota(conn, rota) {
        if (!rota.limite_veiculos) return;
        const [oc] = await conn.execute(`SELECT COUNT(*) AS n FROM licencas WHERE rota_id = ? AND estado IN ${SQL_ESTADOS_VIGENTES} AND (validade IS NULL OR validade >= CURDATE())`, [rota.id]);
        if (Number(oc[0].n) >= Number(rota.limite_veiculos)) throw new ErroNegocio(409, `A rota ${rota.codigo} já atingiu o limite de ${rota.limite_veiculos} veículo(s).`);
    }

    // ---------- Registar licença (nova ou dos livros) ----------
    //   numeroOficial vazio → o sistema atribui o número seguinte.  Com número → licença dos livros (origem LIVRO).
    //   estado: EM_PREPARACAO (por omissão) · DISPONIVEL (notifica o transportador) · ENTREGUE
    async function registarLicenca(req, res, { livroForcado = false } = {}) {
        const b = req.body || {};
        const numeroManual = txt(b.numeroOficial, 40);
        const livro = livroForcado || !!numeroManual;
        try {
            if (livro && (!numeroManual || numeroManual.length < 3)) throw new ErroNegocio(400, 'Indique o número da licença tal como está no livro.');
            const { t, v, rota, tipoLicenca } = await validarAtribuicao(db, b, { livro });
            const dadosOcasional = tipoLicenca === 'Transporte Ocasional' && !livro ? lerOcasional(b) : null;
            const emissao = b.dataEmissao ? String(b.dataEmissao).slice(0, 10) : hojeIso();
            if (!dataValida(emissao)) throw new ErroNegocio(400, 'Data de emissão inválida.');
            if (emissao > hojeIso()) throw new ErroNegocio(400, 'A data de emissão não pode ser no futuro.');
            // A validade é sempre calculada pelo sistema (data de emissão + prazo do tipo de licença).
            // Só as licenças dos livros podem trazer a validade que está escrita no livro.
            const validade = livro && b.validade ? String(b.validade).slice(0, 10) : calcularValidade(tipoLicenca, new Date(`${emissao}T00:00:00`));
            if (!dataValida(validade) || validade < emissao) throw new ErroNegocio(400, 'A validade tem de ser igual ou posterior à data de emissão.');
            // Licença nova: entra sempre em análise (aguarda a aprovação: parecer do Chefe do DTS e despacho do Director).
            // Licença dos livros: já foi autorizada no papel, por isso entra entregue (ou disponível).
            let estado = livro ? normalizarEstado(b.estado || 'ENTREGUE') : 'EM_PREPARACAO';
            if (livro && !['DISPONIVEL', 'ENTREGUE'].includes(estado)) throw new ErroNegocio(400, 'Uma licença dos livros entra como Disponível ou Entregue.');
            if (expirado(validade)) {
                if (!livro) throw new ErroNegocio(400, 'A validade calculada já passou. Verifique a data de emissão.');
                estado = 'EXPIRADA';
            }
            const observacoes = txt(b.observacoes, 1000);

            const r = await comTransacao(db, async (conn) => {
                if (estado !== 'EXPIRADA') {
                    const ativa = await licencaVigente(conn, v.id);
                    if (ativa) throw new ErroNegocio(409, `O veículo ${v.matricula} já tem a licença ${ativa.numero_oficial || ativa.referencia} válida até ${dataPt(ativa.validade)}. Cada veículo só tem uma rota de cada vez: renove ou anule a licença actual.`);
                    await verificarLimiteRota(conn, rota);
                }
                let numero = numeroManual, tipoPedido = 'INICIAL';
                if (livro) {
                    // o mesmo número só se repete na mesma série (renovações do mesmo veículo, rota e tipo)
                    // (cada tipo de licença tem a sua numeração, por isso o mesmo número pode existir noutro tipo)
                    const [dup] = await conn.execute('SELECT veiculo_id, rota_id FROM licencas WHERE numero_oficial = ? AND tipo_licenca = ?', [numero, tipoLicenca]);
                    if (dup.some((x) => Number(x.veiculo_id) !== Number(v.id) || Number(x.rota_id) !== Number(rota.id))) throw new ErroNegocio(409, `O número ${numero} já está registado noutra licença.`);
                    if (dup.length) tipoPedido = 'PRORROGACAO';
                } else {
                    numero = await numeroOficialPara(conn, tipoLicenca);
                }
                const referencia = gerarReferencia();
                const [ins] = await conn.execute(
                    `INSERT INTO licencas (referencia, transportador_id, veiculo_id, rota_id, tipo_licenca, tipo_pedido, origem, estado, observacoes, registado_por,
                                           data_emissao, validade, numero_oficial, director_nome, dados_ocasional, data_disponivel, data_entrega, entregue_a, prazo_limite, data_pedido)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [referencia, t.id, v.id, rota.id, tipoLicenca, tipoPedido, livro ? 'LIVRO' : 'SISTEMA', estado, observacoes, req.user.id, emissao, validade, numero,
                        txt(b.assinadaPor || b.directorNome, 150), dadosOcasional ? JSON.stringify(dadosOcasional) : null,
                        estado === 'DISPONIVEL' ? dataHoraLocal(new Date()) : null, estado === 'ENTREGUE' ? (livro ? emissao : hojeIso()) : null, estado === 'ENTREGUE' ? txt(b.entregueA, 150) : null,
                        livro ? null : prazoNovo(), dataHoraLocal(new Date())]);
                await registarHistorico(conn, ins.insertId, req.user.id, livro ? 'REGISTO_LIVRO' : 'REGISTADA', `Licença ${numero} registada${livro ? ' a partir dos livros' : ''} — ${ROTULO_ESTADO[estado]}${observacoes ? `. ${observacoes}` : ''}`);
                return { id: ins.insertId, numero, referencia };
            });
            await auditoria.registarAtividade(db, req.user.id, `Licença ${r.numero} registada: ${v.matricula} → rota ${rota.codigo} (${t.nome}) — ${ROTULO_ESTADO[estado]}`, req.ip);
            const aviso = estado === 'DISPONIVEL' ? await notificarTransportador(db, r.id, 'DISPONIVEL', { criadoPor: req.user.id })
                : estado === 'EM_PREPARACAO' ? await notificarTransportador(db, r.id, 'EM_PREPARACAO', { criadoPor: req.user.id }) : null;
            res.status(201).json({
                mensagem: estado === 'EM_PREPARACAO'
                    ? `Licença ${r.numero} registada: aguarda a aprovação (prazo: ${PRAZO_HORAS} horas).${fraseNotificacao(aviso)}`
                    : `Licença ${r.numero} registada (${ROTULO_ESTADO[estado].toLowerCase()}${estado !== 'EXPIRADA' ? `, válida até ${dataPt(validade)}` : ''}).${fraseNotificacao(aviso)}`,
                licencaId: r.id, referencia: r.referencia, numeroOficial: r.numero, estado, notificacao: aviso
            });
        } catch (err) {
            if (err instanceof ErroNegocio) return res.status(err.status).json({ mensagem: err.message });
            console.error('[ERRO] Registar licença:', err);
            res.status(500).json({ mensagem: 'Erro interno ao registar a licença.' });
        }
    }
    app.post('/api/licencas', ...cadastro, umPorVeiculo, (req, res) => registarLicenca(req, res));
    app.post('/api/licencas/existente', ...cadastro, umPorVeiculo, (req, res) => registarLicenca(req, res, { livroForcado: true }));

    // ---------- Renovar (mesmo veículo, rota e tipo; mantém o número; a anterior fica RENOVADA) ----------
    app.post('/api/licencas/:id/renovar', ...cadastro, umPorVeiculo, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        try {
            const r = await comTransacao(db, async (conn) => {
                const [rows] = await conn.execute('SELECT * FROM licencas WHERE id = ? FOR UPDATE', [Number(req.params.id)]);
                const l = rows[0];
                if (!l) throw new ErroNegocio(404, 'Licença não encontrada.');
                const estado = estadoEfetivo(l);
                if (l.tipo_licenca === 'Transporte Ocasional') throw new ErroNegocio(409, 'A licença Ocasional não se renova: registe uma nova.');
                if (!['ENTREGUE', 'DISPONIVEL', 'EXPIRADA'].includes(estado)) throw new ErroNegocio(409, 'Só se renovam licenças entregues, disponíveis ou expiradas.');
                if (estado !== 'EXPIRADA' && diasAte(l.validade) > DIAS_RENOVACAO) throw new ErroNegocio(409, `Esta licença é válida até ${dataPt(l.validade)}. A renovação faz-se nos últimos ${DIAS_RENOVACAO} dias.`);
                const [vs] = await conn.execute('SELECT * FROM veiculos WHERE id = ?', [l.veiculo_id]);
                if (!vs[0]) throw new ErroNegocio(404, 'O veículo desta licença já não existe.');
                verificarDocumentos(vs[0], l.tipo_licenca);
                // a nova validade conta a partir do fim da anterior (renovar cedo não faz perder dias)
                const hoje = hojeIso();
                const inicio = l.validade && dia(l.validade) >= hoje ? (() => { const d = new Date(`${dia(l.validade)}T00:00:00`); d.setDate(d.getDate() + 1); return d; })() : new Date(`${hoje}T00:00:00`);
                const validade = calcularValidade(l.tipo_licenca, inicio);
                const referencia = gerarReferencia();
                await conn.execute("UPDATE licencas SET estado = 'RENOVADA' WHERE id = ?", [l.id]);
                const [ins] = await conn.execute(
                    `INSERT INTO licencas (referencia, transportador_id, veiculo_id, rota_id, tipo_licenca, tipo_pedido, origem, estado, observacoes, registado_por, data_emissao, validade, numero_oficial, director_nome, prazo_limite, data_pedido)
                     VALUES (?, ?, ?, ?, ?, 'PRORROGACAO', 'SISTEMA', 'EM_PREPARACAO', ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [referencia, l.transportador_id, l.veiculo_id, l.rota_id, l.tipo_licenca, txt(req.body?.observacoes, 1000) || `Renovação da licença ${l.numero_oficial || l.referencia}`, req.user.id, hoje, validade, l.numero_oficial, l.director_nome, prazoNovo(), dataHoraLocal(new Date())]);
                await registarHistorico(conn, l.id, req.user.id, 'RENOVADA', `Substituída pela renovação ${referencia}`);
                await registarHistorico(conn, ins.insertId, req.user.id, 'REGISTADA', `Renovação da licença ${l.numero_oficial || l.referencia} (válida até ${dataPt(validade)})`);
                return { id: ins.insertId, numero: l.numero_oficial, validade, referencia };
            });
            await auditoria.registarAtividade(db, req.user.id, `Licença ${r.numero} renovada até ${dataPt(r.validade)} (${r.referencia})`, req.ip);
            const aviso = await notificarTransportador(db, r.id, 'EM_PREPARACAO', { criadoPor: req.user.id });
            res.status(201).json({ mensagem: `Renovação registada: licença ${r.numero} válida até ${dataPt(r.validade)}. Aguarda a aprovação (parecer do Chefe do DTS e despacho do Director).${fraseNotificacao(aviso)}`, notificacao: aviso, licencaId: r.id, referencia: r.referencia, tipoPedido: 'PRORROGACAO' });
        } catch (err) {
            if (err instanceof ErroNegocio) return res.status(err.status).json({ mensagem: err.message });
            console.error('[ERRO] Renovar licença:', err);
            res.status(500).json({ mensagem: 'Erro interno ao registar a renovação.' });
        }
    });

    // ---------- Lista ----------
    app.get('/api/licencas', ...leitura, async (req, res) => {
        try {
            const where = [], p = [];
            const q = String(req.query.q || '').trim().toLowerCase();
            if (q) { where.push('(LOWER(l.referencia) LIKE ? OR LOWER(l.numero_oficial) LIKE ? OR LOWER(v.matricula) LIKE ? OR LOWER(t.nome) LIKE ? OR t.nuit LIKE ?)'); p.push(...Array(5).fill(`%${q}%`)); }
            if (idValido(req.query.transportadorId)) { where.push('l.transportador_id = ?'); p.push(Number(req.query.transportadorId)); }
            if (idValido(req.query.rotaId)) { where.push('l.rota_id = ?'); p.push(Number(req.query.rotaId)); }
            if (req.query.tipo) { const tl = normalizarTipoLicenca(req.query.tipo); if (tl) { where.push('l.tipo_licenca = ?'); p.push(tl); } }
            const [rows] = await db.execute(`${SQL_DETALHE}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY l.id DESC`, p);
            let lista = rows.map(formatarLicenca);
            const estado = req.query.estado ? normalizarEstado(req.query.estado) : null;
            if (estado) lista = lista.filter((l) => l.estado === estado);
            const expira = Number(req.query.expira);
            if (expira > 0) lista = lista.filter((l) => l.dias_para_expirar !== null && l.dias_para_expirar <= expira);
            res.json(paginar(req, res, lista));
        } catch (err) {
            console.error('[ERRO] Listar licenças:', err);
            res.status(500).json({ mensagem: 'Erro ao obter as licenças.' });
        }
    });

    // ---------- Detalhe: histórico e notificações ----------
    app.get('/api/licencas/:id', ...leitura, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id);
        try {
            const [rows] = await db.execute(`${SQL_DETALHE} WHERE l.id = ?`, [id]);
            if (!rows[0]) return res.status(404).json({ mensagem: 'Licença não encontrada.' });
            const [hist] = await db.execute(
                `SELECT p.decisao, p.parecer_texto, p.criado_em, u.nome AS utilizador FROM pareceres_tecnicos p LEFT JOIN utilizadores u ON u.id = p.tecnico_id
                 WHERE p.licenca_id = ? ORDER BY p.id`, [id]);
            let notificacoes = [];
            try {
                const [ns] = await db.execute('SELECT n.tipo, n.canal, n.destino, n.estado, n.detalhe, n.criado_em, u.nome AS utilizador FROM notificacoes n LEFT JOIN utilizadores u ON u.id = n.criado_por WHERE n.licenca_id = ? ORDER BY n.id DESC', [id]);
                notificacoes = ns;
            } catch (_) { /* tabela ainda não criada */ }
            res.json({ ...formatarLicenca(rows[0]), historico: hist, notificacoes });
        } catch (err) {
            console.error('[ERRO] Detalhe da licença:', err);
            res.status(500).json({ mensagem: 'Erro ao obter a licença.' });
        }
    });

    // ---------- Mudar o estado ----------
    //   AUTORIZADA / INDEFERIDA: aprovação num só passo — parecer do Chefe do DTS (parecer) e despacho do Director
    //     (dataDespacho, director, despacho); para INDEFERIDA o motivo é obrigatório
    //   DISPONIVEL (notifica) · ENTREGUE · ANULADA (motivo obrigatório)
    app.patch('/api/licencas/:id/estado', ...staff, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id);
        const novo = normalizarEstado(req.body?.estado);
        const motivo = txt(req.body?.motivo || req.body?.parecerTexto, 500);
        const parecer = txt(req.body?.parecer, 1000);
        if (!podeTransitar(req.user.perfil)) return res.status(403).json({ mensagem: 'Só o Funcionário de Licenciamento ou o Administrador alteram licenças.' });
        if (!['AUTORIZADA', 'INDEFERIDA', 'DISPONIVEL', 'ENTREGUE', 'ANULADA'].includes(novo)) return res.status(400).json({ mensagem: 'Estado inválido.' });
        try {
            const { atual, l } = await comTransacao(db, async (conn) => {
                const [rows] = await conn.execute('SELECT l.id, l.estado, l.validade, l.data_emissao, l.data_pedido, l.tipo_licenca, l.tipo_pedido, l.referencia, l.numero_oficial, l.origem, l.director_nome, v.matricula FROM licencas l LEFT JOIN veiculos v ON l.veiculo_id = v.id WHERE l.id = ? FOR UPDATE', [id]);
                const l = rows[0];
                if (!l) throw new ErroNegocio(404, 'Licença não encontrada.');
                const atual = estadoEfetivo(l);
                if (!(TRANSICOES[atual] || []).includes(novo)) {
                    throw new ErroNegocio(409, atual === 'EXPIRADA' ? 'Esta licença expirou: registe a renovação.' : `Não é possível passar de "${ROTULO_ESTADO[atual] || atual}" para "${ROTULO_ESTADO[novo]}".`);
                }
                if (novo === 'ANULADA' && (!motivo || motivo.length < 5)) throw new ErroNegocio(400, 'Indique o motivo da anulação (mínimo 5 caracteres).');
                if (novo === 'INDEFERIDA' && (!motivo || motivo.length < 5)) throw new ErroNegocio(400, 'Indique o motivo do indeferimento (mínimo 5 caracteres): é comunicado ao transportador.');
                if (!['ANULADA', 'INDEFERIDA'].includes(novo)) await garantirNumero(conn, l);
                const sets = ['estado = ?'], vals = [novo];
                const agora = dataHoraLocal(new Date());
                let evento = novo, detalheHist = null;
                if (novo === 'AUTORIZADA' || novo === 'INDEFERIDA') {
                    // aprovação: parecer do Chefe do DTS (1.ª instância) e despacho do Director Provincial (última instância),
                    // registados pelo funcionário a partir dos documentos assinados
                    const dataDesp = req.body?.dataDespacho ? String(req.body.dataDespacho).slice(0, 10) : hojeIso();
                    if (!dataValida(dataDesp) || dataDesp > hojeIso()) throw new ErroNegocio(400, 'Data do despacho inválida (não pode ser no futuro).');
                    const pedido = paraData(l.data_pedido);
                    if (pedido && dataDesp < dia(pedido)) throw new ErroNegocio(400, 'A data do despacho não pode ser anterior ao registo do pedido.');
                    const director = txt(req.body?.director, 150) || l.director_nome || DIRECTOR();
                    const autorizada = novo === 'AUTORIZADA';
                    const texto = autorizada ? txt(req.body?.despacho, 1000) : motivo;
                    sets.push('parecer_chefe = ?', 'parecer_por = ?', 'parecer_em = ?', 'data_despacho = ?', 'director_nome = ?', 'despacho_texto = ?', 'despacho_por = ?', 'despacho_em = ?');
                    vals.push(parecer, req.user.id, agora, dataDesp, director, texto, req.user.id, agora);
                    detalheHist = `${autorizada ? 'Autorizada' : 'Indeferida'} por despacho do Director ${director} de ${dataPt(dataDesp)}${texto ? `: ${texto}` : ''}${parecer ? ` · Parecer do Chefe do DTS: ${parecer}` : ''}`;
                    // licença nova: a emissão e a validade contam a partir do despacho (a renovação mantém a sua validade)
                    if (autorizada && l.origem !== 'LIVRO' && l.tipo_pedido !== 'PRORROGACAO' && dataDesp !== dia(l.data_emissao)) {
                        sets.push('data_emissao = ?', 'validade = ?'); vals.push(dataDesp, calcularValidade(l.tipo_licenca, new Date(`${dataDesp}T00:00:00`)));
                    }
                }
                if (novo === 'AUTORIZADA' || novo === 'INDEFERIDA') sets.push('concluido_em = ?'), vals.push(agora);
                if (novo === 'INDEFERIDA') { sets.push('parecer_texto = ?'); vals.push(motivo); }
                if (novo === 'DISPONIVEL') sets.push('data_disponivel = NOW()');
                if (novo === 'ENTREGUE') {
                    const dataEntrega = req.body?.dataEntrega && dataValida(String(req.body.dataEntrega)) ? String(req.body.dataEntrega) : hojeIso();
                    sets.push('data_entrega = ?', 'entregue_a = ?'); vals.push(dataEntrega, txt(req.body?.entregueA, 150));
                }
                if (novo === 'ANULADA') { sets.push('parecer_texto = ?'); vals.push(motivo); }
                await conn.execute(`UPDATE licencas SET ${sets.join(', ')} WHERE id = ?`, [...vals, id]);
                const detalhe = detalheHist || (novo === 'ENTREGUE' && req.body?.entregueA ? `Levantada por ${txt(req.body.entregueA, 150)}` : motivo);
                await registarHistorico(conn, id, req.user.id, evento, detalhe);
                return { atual, l };
            });
            await auditoria.registarAtividade(db, req.user.id, `Licença ${l.numero_oficial || l.referencia} (${l.matricula || 's/ matrícula'}): ${ROTULO_ESTADO[atual]} → ${ROTULO_ESTADO[novo]}`, req.ip);
            const aviso = ['DISPONIVEL', 'ANULADA', 'INDEFERIDA'].includes(novo) ? await notificarTransportador(db, id, novo, { criadoPor: req.user.id, extra: { motivo } }) : null;
            const textos = {
                AUTORIZADA: 'Aprovação registada: licença autorizada. Imprima a licença e marque-a como disponível.',
                INDEFERIDA: 'Indeferimento registado. A viatura fica livre para um novo pedido.',
                DISPONIVEL: 'Licença marcada como disponível para levantamento.', ENTREGUE: 'Licença marcada como entregue ao transportador.', ANULADA: 'Licença anulada: a rota fica livre para este veículo.'
            };
            res.json({ mensagem: `${textos[novo]}${fraseNotificacao(aviso)}`, estado: novo, notificacao: aviso });
        } catch (err) {
            if (err instanceof ErroNegocio) return res.status(err.status).json({ mensagem: err.message });
            console.error('[ERRO] Mudar estado da licença:', err);
            res.status(500).json({ mensagem: `Erro interno ao actualizar a licença (${err.code || err.message}). Veja a mensagem no terminal do servidor.` });
        }
    });

    // ---------- Editar os dados de uma licença (correcções: rota, datas, quem assina, número dos livros, observações) ----------
    app.patch('/api/licencas/:id', ...cadastro, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id), b = req.body || {};
        try {
            const r = await comTransacao(db, async (conn) => {
                const [rows] = await conn.execute('SELECT * FROM licencas WHERE id = ? FOR UPDATE', [id]);
                const l = rows[0];
                if (!l) throw new ErroNegocio(404, 'Licença não encontrada.');
                if (['RENOVADA', 'ANULADA', 'INDEFERIDA'].includes(l.estado)) throw new ErroNegocio(409, 'Uma licença renovada, anulada ou indeferida já não se edita.');
                const sets = {}, mudou = [];
                if (b.rotaId !== undefined && Number(b.rotaId) !== Number(l.rota_id)) {
                    if (!idValido(b.rotaId)) throw new ErroNegocio(400, 'Escolha a rota.');
                    const [rs] = await conn.execute('SELECT * FROM rotas WHERE id = ?', [Number(b.rotaId)]);
                    const rota = rs[0];
                    if (!rota) throw new ErroNegocio(404, 'Rota não encontrada.');
                    if (String(rota.estado).toLowerCase() !== 'ativa') throw new ErroNegocio(409, `A rota ${rota.codigo} não está activa.`);
                    if (!rotaAceitaLicenca(rota.tipo, l.tipo_licenca)) throw new ErroNegocio(400, `A rota ${rota.codigo} é de ${rota.tipo} e não aceita licenças de "${l.tipo_licenca}".`);
                    if (estadoEfetivo(l) !== 'EXPIRADA') await verificarLimiteRota(conn, rota);
                    sets.rota_id = rota.id; mudou.push(`rota ${rota.codigo}`);
                }
                const emissao = b.dataEmissao !== undefined ? String(b.dataEmissao || '').slice(0, 10) : dia(l.data_emissao);
                const validade = b.validade !== undefined ? String(b.validade || '').slice(0, 10) : dia(l.validade);
                if (b.dataEmissao !== undefined && emissao !== dia(l.data_emissao)) {
                    if (!dataValida(emissao) || emissao > hojeIso()) throw new ErroNegocio(400, 'Data de emissão inválida.');
                    sets.data_emissao = emissao; mudou.push('data de emissão');
                }
                if (b.validade !== undefined && validade !== dia(l.validade)) {
                    if (!dataValida(validade)) throw new ErroNegocio(400, 'Validade inválida.');
                    sets.validade = validade; mudou.push(`validade ${dataPt(validade)}`);
                }
                if (emissao && validade && validade < emissao) throw new ErroNegocio(400, 'A validade tem de ser igual ou posterior à data de emissão.');
                if (b.numeroOficial !== undefined && txt(b.numeroOficial, 40) !== l.numero_oficial) {
                    if (l.origem !== 'LIVRO') throw new ErroNegocio(400, 'O número atribuído pelo sistema não se altera. Só as licenças dos livros têm número editável.');
                    const numero = txt(b.numeroOficial, 40);
                    if (!numero || numero.length < 3) throw new ErroNegocio(400, 'Indique o número da licença tal como está no livro.');
                    const [dup] = await conn.execute('SELECT id FROM licencas WHERE numero_oficial = ? AND tipo_licenca = ? AND id <> ? AND veiculo_id <> ?', [numero, l.tipo_licenca, id, l.veiculo_id || 0]);
                    if (dup.length) throw new ErroNegocio(409, `O número ${numero} já está registado noutra licença.`);
                    sets.numero_oficial = numero; mudou.push(`número ${numero}`);
                }
                if (b.assinadaPor !== undefined) { const v = txt(b.assinadaPor, 150); if (v !== l.director_nome) { sets.director_nome = v; mudou.push('quem assina'); } }
                if (b.observacoes !== undefined) { const v = txt(b.observacoes, 1000); if (v !== l.observacoes) { sets.observacoes = v; mudou.push('observações'); } }
                if (l.estado === 'ENTREGUE') {
                    if (b.entregueA !== undefined) { const v = txt(b.entregueA, 150); if (v !== l.entregue_a) { sets.entregue_a = v; mudou.push('quem levantou'); } }
                    if (b.dataEntrega !== undefined && b.dataEntrega && String(b.dataEntrega).slice(0, 10) !== dia(l.data_entrega)) {
                        if (!dataValida(String(b.dataEntrega).slice(0, 10))) throw new ErroNegocio(400, 'Data de entrega inválida.');
                        sets.data_entrega = String(b.dataEntrega).slice(0, 10); mudou.push('data de entrega');
                    }
                }
                const campos = Object.keys(sets);
                if (!campos.length) throw new ErroNegocio(400, 'Nada para actualizar.');
                await conn.execute(`UPDATE licencas SET ${campos.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...campos.map((c) => sets[c]), id]);
                await registarHistorico(conn, id, req.user.id, 'EDITADA', `Dados corrigidos: ${mudou.join(', ')}`);
                return { numero: sets.numero_oficial || l.numero_oficial || l.referencia, mudou };
            });
            await auditoria.registarAtividade(db, req.user.id, `Licença ${r.numero} editada (${r.mudou.join(', ')})`, req.ip);
            res.json({ mensagem: 'Licença actualizada.' });
        } catch (err) {
            if (err instanceof ErroNegocio) return res.status(err.status).json({ mensagem: err.message });
            console.error('[ERRO] Editar licença:', err);
            res.status(500).json({ mensagem: 'Erro interno ao editar a licença.' });
        }
    });

    // ---------- Eliminar uma licença (registo errado). Uma licença substituída por renovação só sai depois da renovação. ----------
    app.delete('/api/licencas/:id', ...cadastro, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id);
        try {
            const l = await comTransacao(db, async (conn) => {
                const [rows] = await conn.execute('SELECT l.*, v.matricula FROM licencas l LEFT JOIN veiculos v ON v.id = l.veiculo_id WHERE l.id = ? FOR UPDATE', [id]);
                const l = rows[0];
                if (!l) throw new ErroNegocio(404, 'Licença não encontrada.');
                if (l.estado === 'RENOVADA') throw new ErroNegocio(409, 'Esta licença foi substituída por uma renovação: elimine primeiro a renovação.');
                await apagarLicencas(conn, [id]);
                return l;
            });
            await auditoria.registarAtividade(db, req.user.id, `Licença eliminada: ${l.numero_oficial || l.referencia} (${l.matricula || 's/ matrícula'})`, req.ip);
            res.json({ mensagem: `Licença ${l.numero_oficial || l.referencia} eliminada.` });
        } catch (err) {
            if (err instanceof ErroNegocio) return res.status(err.status).json({ mensagem: err.message });
            console.error('[ERRO] Eliminar licença:', err);
            res.status(500).json({ mensagem: 'Erro interno ao eliminar a licença.' });
        }
    });

    // ---------- Notificar novamente o transportador (estado actual da licença) ----------
    app.post('/api/licencas/:id/notificar', ...cadastro, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id);
        try {
            const [rows] = await db.execute('SELECT id, estado, validade FROM licencas WHERE id = ?', [id]);
            if (!rows[0]) return res.status(404).json({ mensagem: 'Licença não encontrada.' });
            const e = estadoEfetivo(rows[0]);
            const dias = diasAte(rows[0].validade);
            const tipo = ['EM_PREPARACAO', 'AUTORIZADA'].includes(e) ? 'EM_PREPARACAO' : e === 'INDEFERIDA' ? 'INDEFERIDA' : e === 'DISPONIVEL' ? 'DISPONIVEL' : e === 'EXPIRADA' ? 'EXPIRADA' : e === 'ANULADA' ? 'ANULADA' : e === 'ENTREGUE' && dias !== null && dias <= DIAS_RENOVACAO ? 'EXPIRA' : null;
            if (!tipo) return res.status(409).json({ mensagem: 'Não há nada a notificar neste estado (notifica-se quando a licença está em análise, foi indeferida, fica disponível, está a expirar, expirou ou foi anulada).' });
            const n = await notificarTransportador(db, id, tipo, { criadoPor: req.user.id });
            await auditoria.registarAtividade(db, req.user.id, `Notificação (${tipo}) da licença #${id}: ${n.estado}`, req.ip);
            const ok = n.estado === 'ENVIADA';
            res.status(ok ? 200 : 422).json({ mensagem: ok ? `Notificação enviada para ${n.destino}.` : n.motivo, notificacao: n });
        } catch (err) {
            console.error('[ERRO] Notificar transportador:', err);
            res.status(500).json({ mensagem: 'Erro ao enviar a notificação.' });
        }
    });

    // ---------- PDF da licença (para imprimir) ----------
    app.get('/api/licencas/:id/pdf', ...staff, async (req, res) => {
        if (!idValido(req.params.id)) return res.status(400).json({ mensagem: 'Identificador inválido.' });
        const id = Number(req.params.id);
        try {
            let [rows] = await db.execute(`${SQL_DETALHE} WHERE l.id = ?`, [id]);
            let l = rows[0];
            if (!l) return res.status(404).json({ mensagem: 'Licença não encontrada.' });
            if (ESTADOS_VIGENTES.includes(normalizarEstado(l.estado)) && (!l.numero_oficial || !l.validade)) {
                await comTransacao(db, (conn) => garantirNumero(conn, { ...l }));
                [rows] = await db.execute(`${SQL_DETALHE} WHERE l.id = ?`, [id]); l = rows[0];
            }
            const estado = estadoEfetivo(l);
            if (!ESTADOS_IMPRIMIVEIS.includes(estado)) return res.status(409).json({ mensagem: estado === 'EXPIRADA' ? 'Esta licença expirou: registe a renovação.' : ESTADOS_EM_APROVACAO.includes(estado) ? 'A licença só se imprime depois do despacho do Director.' : `Não se imprime uma licença ${(ROTULO_ESTADO[estado] || estado).toLowerCase()}.` });
            // renovações: licenças anteriores com o mesmo número oficial (a primeira é a licença inicial).
            // Filtra-se pelo tipo e pela viatura: cada tipo tem numeração própria, por isso o número sozinho não identifica a série.
            let prorrogacoes = [], emissaoInicial = dia(l.data_emissao);
            if (l.numero_oficial) {
                const [serie] = await db.execute("SELECT id, data_emissao, validade FROM licencas WHERE numero_oficial = ? AND tipo_licenca = ? AND veiculo_id = ? AND estado <> 'ANULADA' ORDER BY id", [l.numero_oficial, l.tipo_licenca, l.veiculo_id]);
                if (serie.length) {
                    emissaoInicial = dia(serie[0].data_emissao) || emissaoInicial;
                    prorrogacoes = serie.slice(1).filter((x) => x.id <= l.id).map((x) => ({ de: dia(x.data_emissao), ate: dia(x.validade) }));
                }
            }
            let ocasional = null; try { ocasional = l.dados_ocasional ? JSON.parse(l.dados_ocasional) : null; } catch (_) { /* dados antigos */ }
            await gerarLicencaPdf(res, {
                ...l, ocasional, operador: l.transportador_nome, nuit: l.transportador_nuit,
                tipo_requerente: l.tipo_pessoa === 'COLECTIVA' ? 'EMPRESA' : 'SINGULAR',
                morada_requerente: [l.transportador_morada, l.transportador_distrito].filter(Boolean).join(', '), telefone_requerente: l.transportador_telefone,
                rota: l.rota_origem ? `${l.rota_origem} - ${l.rota_destino}` : null,
                validade: dia(l.validade), data_emissao: emissaoInicial, data_despacho: dia(l.data_despacho) || dia(l.data_emissao), prorrogacoes
            });
            await auditoria.registarAtividade(db, req.user.id, `PDF da licença ${l.numero_oficial || l.referencia} gerado`, req.ip);
        } catch (err) {
            console.error('[ERRO] PDF:', err);
            if (!res.headersSent) res.status(500).json({ mensagem: 'Erro ao gerar o PDF.' });
        }
    });
}

module.exports = { registar, apagarLicencas, completarLicencasSemNumero, garantirNumero, SQL_DETALHE, formatarLicenca, expirarLicencas, avisarExpiracoes, numeroOficialPara, registarHistorico, estadoEfetivo, validarAtribuicao, notificarTransportador, ROTULO_ESTADO };