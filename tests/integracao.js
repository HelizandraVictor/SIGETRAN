// Testes de integração do SIGETRAN (sistema interno da DPTC).
// Arranca o servidor REAL com uma base de dados SQLite em memória — não precisa de MySQL.
// Uso: npm test
const { spawn } = require('child_process');
const path = require('path');

const PORTA = String(3900 + Math.floor(Math.random() * 90));
const B = `http://localhost:${PORTA}`;
let ok = 0, falhas = 0;
const verificar = (cond, msg, extra) => { if (cond) { ok++; console.log('  ✓', msg); } else { falhas++; console.log('  ✗', msg, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ''); } };
const dia = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

async function J(metodo, url, corpo, token) {
    const r = await fetch(B + url, { method: metodo, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined });
    const tipo = r.headers.get('content-type') || '';
    return { s: r.status, h: r.headers, b: tipo.includes('json') ? await r.json() : (await r.arrayBuffer()).byteLength };
}
const entrar = async (u, p) => (await J('POST', '/api/auth/login', { username: u, password: p })).b.token;

async function testes() {
    console.log('\n[Autenticação e perfis]');
    const f = await entrar('func@dptc.test', 'Func#2026test');
    const d = await entrar('director@dptc.test', 'Func#2026test');
    const a = await entrar('admin@sigetran.gov.mz', 'AdminTeste#2026');
    verificar(f && d && a, 'o Funcionário, o Director e o Administrador entram');
    verificar((await J('POST', '/api/auth/login', { username: 'func@dptc.test', password: 'errada1' })).s === 401, 'palavra-passe errada → 401');
    verificar((await J('GET', '/api/transportadores')).s === 401, 'sem sessão → 401');
    verificar((await J('POST', '/api/auth/register', { email: 'x@y.z' })).s === 404, 'não existe registo público');
    const h = (await J('GET', '/index.html')).h;
    verificar(h.get('content-security-policy') && h.get('x-content-type-options') === 'nosniff', 'cabeçalhos de segurança presentes');

    console.log('\n[Transportadores]');
    let r = await J('POST', '/api/transportadores', { nome: 'Transportes Muanza, Lda', tipoPessoa: 'Colectiva', nuit: '400555111', telefone: '847001122', email: 'muanza@teste.mz', distrito: 'Pemba', numeroProcesso: 'LV-12/045' }, f);
    verificar(r.s === 201, 'Funcionário regista transportador', r.b); const tid = r.b.transportadorId;
    verificar((await J('POST', '/api/transportadores', { nome: 'Outro', nuit: '400555111' }, f)).s === 409, 'NUIT duplicado → 409');
    verificar((await J('POST', '/api/transportadores', { nome: 'X', nuit: '123' }, f)).s === 400, 'NUIT inválido → 400');
    verificar((await J('POST', '/api/transportadores', { nome: 'Pelo Director' }, d)).s === 403, 'o Director não regista transportadores');
    r = await J('POST', '/api/transportadores', { nome: 'Abdul Momade', distrito: 'Chiure' }, f); const tid2 = r.b.transportadorId;
    verificar(r.s === 201, 'transportador só com nome (distrito sem acento aceite)');
    r = await J('GET', '/api/transportadores?pagina=1&limite=1', null, f);
    verificar(r.b.length === 1 && r.h.get('x-total-count') === '2', 'paginação com X-Total-Count');

    console.log('\n[Veículos]');
    r = await J('POST', '/api/veiculos', { transportadorId: tid, matricula: 'aht-201-mp', tipo: 'Minibus', marca: 'Toyota', capacidade: 15, validadeInspecao: dia(200), validadeSeguro: dia(200) }, f);
    verificar(r.s === 201, 'regista veículo completo', r.b); const vid = r.b.veiculoId;
    verificar((await J('POST', '/api/veiculos', { transportadorId: tid2, matricula: 'AHT-201-MP', tipo: 'Minibus' }, f)).s === 409, 'matrícula repetida → 409');
    r = await J('POST', '/api/veiculos', { transportadorId: tid, matricula: 'CAM-900-MP', tipo: 'Camião' }, f);
    verificar(r.s === 201, 'veículo mínimo (matrícula + tipo)'); const cam = r.b.veiculoId;
    r = await J('POST', '/api/veiculos', { transportadorId: tid2, matricula: 'VEN-001-MP', tipo: 'Minibus', capacidade: 15, validadeInspecao: dia(-3), validadeSeguro: dia(100) }, f); const vencido = r.b.veiculoId;
    r = await J('POST', '/api/veiculos', { transportadorId: tid2, matricula: 'BUS-777-MP', tipo: 'Autocarro', capacidade: 40, validadeInspecao: dia(100), validadeSeguro: dia(100) }, f); const bus = r.b.veiculoId;
    verificar((await J('GET', `/api/veiculos?transportadorId=${tid}`, null, d)).b.length === 2, 'filtra veículos por transportador');

    console.log('\n[Rotas]');
    const rotas = (await J('GET', '/api/rotas', null, f)).b;
    verificar(rotas.length === 16, '16 rotas iniciais (INE)');
    r = await J('POST', '/api/rotas', { codigo: 'R-17', origem: 'Montepuez', destino: 'Balama', distancia: 58, limiteVeiculos: 1 }, f);
    verificar(r.s === 201, 'Funcionário cria rota com limite de 1 veículo', r.b); const rLim = r.b.rotaId;
    verificar((await J('POST', '/api/rotas', { codigo: 'R-18', origem: 'montepuez', destino: 'BALAMA' }, f)).s === 409, 'rota repetida → 409');
    verificar((await J('PATCH', `/api/rotas/${rLim}`, { estado: 'Inativa' }, d)).s === 403, 'o Director não altera rotas');

    console.log('\n[Registo → aprovação (parecer do Chefe do DTS + despacho do Director) → disponível (notifica) → entregue]');
    r = await J('POST', '/api/licencas', { transportadorId: tid, veiculoId: vid, rotaId: rotas[0].id, tipoLicenca: 'Transporte de Passageiros', validade: '2040-01-01' }, f);
    verificar(r.s === 201 && r.b.estado === 'EM_PREPARACAO' && /^0001\/INIC\.\/DPTC-CD\/\d{4}$/.test(r.b.numeroOficial), 'Funcionário regista a licença (n.º oficial imediato, em análise)', r.b); const lid = r.b.licencaId;
    {
        const lv1 = (await J('GET', `/api/licencas/${lid}`, null, f)).b;
        const esperado = (() => { const d = new Date(); d.setFullYear(d.getFullYear() + 1); return d.toISOString().slice(0, 10); })();
        verificar(String(lv1.validade).slice(0, 10) === esperado, 'a validade é calculada pelo sistema (emissão + 1 ano), mesmo que venha outra', lv1.validade);
    }
    verificar((await J('POST', '/api/licencas', { transportadorId: tid, veiculoId: vid, rotaId: rotas[1].id, tipoLicenca: 'Transporte de Passageiros' }, f)).s === 409, 'um veículo, uma licença → 409');
    r = await J('POST', '/api/licencas', { transportadorId: tid, veiculoId: cam, rotaId: rotas[1].id, tipoLicenca: 'Transporte de Cargas' }, f);
    verificar(r.s === 400 && /carga líquida/.test(r.b.mensagem), 'veículo sem dados obrigatórios → 400', r.b);
    r = await J('POST', '/api/licencas', { transportadorId: tid2, veiculoId: vencido, rotaId: rotas[1].id, tipoLicenca: 'Transporte de Passageiros' }, f);
    verificar(r.s >= 400 && /inspe/i.test(r.b.mensagem), 'inspecção expirada → recusada', [r.s, r.b]);
    verificar((await J('POST', '/api/licencas', { transportadorId: tid2, veiculoId: vid, rotaId: rotas[1].id, tipoLicenca: 'Transporte de Passageiros' }, f)).s === 400, 'veículo de outro transportador → 400');
    verificar((await J('PATCH', `/api/licencas/${lid}/estado`, { estado: 'DISPONIVEL' }, d)).s === 403, 'o Director só consulta (não altera licenças)');
    {
        const l0 = (await J('GET', `/api/licencas/${lid}`, null, f)).b;
        const h = (new Date(String(l0.prazo_limite).replace(' ', 'T')) - Date.now()) / 36e5;
        verificar(h > 47 && h <= 48 && l0.horas_restantes > 47 && l0.fora_prazo === false, 'o prazo de 48 horas começa no registo', [l0.prazo_limite, l0.horas_restantes]);
    }
    verificar((await J('GET', `/api/licencas/${lid}/pdf`, null, f)).s === 409, 'sem aprovação não se imprime a licença');
    verificar((await J('PATCH', `/api/licencas/${lid}/estado`, { estado: 'DISPONIVEL' }, f)).s === 409, 'não se salta a aprovação');
    r = await J('PATCH', `/api/licencas/${lid}/estado`, { estado: 'AUTORIZADA', dataDespacho: dia(1) }, f);
    verificar(r.s === 400, 'despacho com data no futuro → 400', r.b);
    const [x1, x2] = await Promise.all([1, 2].map(() => J('PATCH', `/api/licencas/${lid}/estado`, { estado: 'AUTORIZADA', parecer: 'Documentação conforme.', director: 'Director Provincial (teste)', despacho: 'Autorizo.' }, f)));
    verificar([x1.s, x2.s].sort().join() === '200,409', 'aprovação em duplicado: uma passa, a outra → 409', [x1.s, x2.s]);
    {
        const l1 = (await J('GET', `/api/licencas/${lid}`, null, f)).b;
        verificar(l1.estado === 'AUTORIZADA' && l1.parecer_chefe === 'Documentação conforme.' && l1.director_nome === 'Director Provincial (teste)' && l1.data_despacho === dia(0) && l1.prazo_cumprido === true && l1.horas_restantes === null,
            'parecer, despacho e prazo cumprido ficam na licença', l1);
    }
    verificar((await J('GET', `/api/licencas/${lid}/pdf`, null, f)).b > 1000, 'PDF da licença autorizada gerado');
    r = await J('PATCH', `/api/licencas/${lid}/estado`, { estado: 'DISPONIVEL' }, f);
    verificar(r.s === 200 && /notificado por e-mail/.test(r.b.mensagem), 'ao ficar disponível o transportador é notificado por e-mail', r.b);
    r = await J('PATCH', `/api/licencas/${lid}/estado`, { estado: 'ENTREGUE', entregueA: 'Abel Muanza' }, f);
    verificar(r.s === 200, 'licença entregue (com o nome de quem levantou)', r.b);
    let det = (await J('GET', `/api/licencas/${lid}`, null, f)).b;
    verificar(det.historico.length === 4 && det.estado === 'ENTREGUE' && det.entregue_a === 'Abel Muanza' && det.historico.some((h) => h.decisao === 'AUTORIZADA'),
        'histórico: registada → autorizada → disponível → entregue', det.historico);
    verificar(det.notificacoes.length === 2 && det.notificacoes.every((n) => n.estado === 'ENVIADA') && ['EM_PREPARACAO', 'DISPONIVEL'].every((t) => det.notificacoes.some((n) => n.tipo === t)), 'avisos «em análise» e «disponível» registados na licença', det.notificacoes);
    verificar((await J('POST', `/api/licencas/${lid}/renovar`, {}, f)).s === 409, 'renovação só nos últimos 30 dias');

    console.log('\n[Numeração por tipo e registos em simultâneo]');
    // cada tipo de licença tem a sua série: o n.º 0099 de Cargas não impede o 0099 de Passageiros vindo dos livros
    const mk = async (i, tipo, extra) => (await J('POST', '/api/veiculos', { transportadorId: tid, matricula: `TST ${500 + i} MC`, tipo, marca: 'Toyota', capacidade: 15, validadeInspecao: dia(200), validadeSeguro: dia(200), ...extra }, f)).b.veiculoId;
    const vt = []; for (let i = 0; i < 9; i++) vt.push(await mk(i, 'Minibus'));
    const camiao = await mk(9, 'Camiao', { cargaLiquida: 20 });
    const rotaLivre = (await J('GET', '/api/rotas', null, f)).b.find((x) => x.codigo === 'R-05').id;
    const lp = await J('POST', '/api/licencas/existente', { transportadorId: tid, veiculoId: vt[8], rotaId: rotaLivre, tipoLicenca: 'Transporte de Passageiros', numeroOficial: '0777/INIC./DPTC-CD/2026', dataEmissao: dia(-5) }, f);
    const lcg = await J('POST', '/api/licencas/existente', { transportadorId: tid, veiculoId: camiao, rotaId: rotaLivre, tipoLicenca: 'Transporte de Cargas', numeroOficial: '0777/INIC./DPTC-CD/2026', dataEmissao: dia(-3) }, f);
    verificar(lp.s === 201 && lcg.s === 201, 'o mesmo número é aceite em tipos de licença diferentes', [lp.b, lcg.b]);
    verificar((await J('POST', '/api/licencas/existente', { transportadorId: tid, veiculoId: vt[7], rotaId: rotaLivre, tipoLicenca: 'Transporte de Passageiros', numeroOficial: '0777/INIC./DPTC-CD/2026', dataEmissao: dia(-5) }, f)).s === 409, 'o mesmo número no mesmo tipo é recusado');
    // sete registos ao mesmo tempo: nenhum número repetido
    const sim = await Promise.all(vt.slice(0, 7).map((v) => J('POST', '/api/licencas', { transportadorId: tid, veiculoId: v, rotaId: rotaLivre, tipoLicenca: 'Transporte de Passageiros' }, f)));
    verificar(sim.every((x) => x.s === 201) && new Set(sim.map((x) => x.b.numeroOficial)).size === sim.length, 'sete registos em simultâneo recebem sete números diferentes', sim.map((x) => x.b.numeroOficial || x.b.mensagem));
    const dupla = await Promise.all([1, 2].map(() => J('POST', '/api/licencas', { transportadorId: tid, veiculoId: vt[7], rotaId: rotaLivre, tipoLicenca: 'Transporte de Passageiros' }, f)));
    verificar(dupla.map((x) => x.s).sort().join() === '201,409', 'dois pedidos em simultâneo para a mesma viatura: só um passa', dupla.map((x) => x.s));
    for (const x of [lp, lcg, ...sim, dupla.find((y) => y.s === 201)]) await J('DELETE', `/api/licencas/${x.b.licencaId}`, null, f);
    for (const v of [...vt, camiao]) await J('DELETE', `/api/veiculos/${v}?confirmar=1`, null, f);

    console.log('\n[Notificação sem e-mail, limite da rota e anulação]');
    r = await J('POST', '/api/licencas', { transportadorId: tid2, veiculoId: bus, rotaId: rLim, tipoLicenca: 'Transporte de Passageiros', estado: 'DISPONIVEL' }, f); const lb = r.b.licencaId;
    verificar(r.s === 201 && r.b.notificacao.estado === 'SEM_CONTACTO', 'transportador sem e-mail: fica registado para contacto por telefone', r.b);
    verificar((await J('POST', `/api/licencas/${lb}/notificar`, {}, f)).s === 422, 'notificar novamente sem e-mail → aviso');
    r = await J('POST', '/api/veiculos', { transportadorId: tid2, matricula: 'BUS-778-MP', tipo: 'Autocarro', capacidade: 40, validadeInspecao: dia(100), validadeSeguro: dia(100) }, f);
    verificar((await J('POST', '/api/licencas', { transportadorId: tid2, veiculoId: r.b.veiculoId, rotaId: rLim, tipoLicenca: 'Transporte de Passageiros' }, f)).s === 409, 'rota no limite de veículos → 409');
    verificar((await J('PATCH', `/api/licencas/${lb}/estado`, { estado: 'ANULADA' }, f)).s === 400, 'anular sem motivo → 400');
    verificar((await J('PATCH', `/api/licencas/${lb}/estado`, { estado: 'ANULADA', motivo: 'Pedido do titular.' }, f)).s === 200, 'Funcionário anula com motivo');
    verificar((await J('PATCH', `/api/licencas/${lb}/estado`, { estado: 'DISPONIVEL' }, f)).s === 409, 'licença anulada não volta atrás');

    console.log('\n[Indeferimento]');
    r = await J('POST', '/api/licencas', { transportadorId: tid2, veiculoId: bus, rotaId: rLim, tipoLicenca: 'Transporte de Passageiros' }, f); const li1 = r.b.licencaId;
    verificar(r.s === 201, 'a viatura da licença anulada pode pedir de novo', r.b);
    verificar((await J('PATCH', `/api/licencas/${li1}/estado`, { estado: 'INDEFERIDA' }, f)).s === 400, 'indeferir sem motivo → 400');
    r = await J('PATCH', `/api/licencas/${li1}/estado`, { estado: 'INDEFERIDA', motivo: 'Viatura sem condições para a rota.', parecer: 'Parecer desfavorável.' }, f);
    det = (await J('GET', `/api/licencas/${li1}`, null, f)).b;
    verificar(r.s === 200 && det.estado === 'INDEFERIDA' && det.despacho_texto === 'Viatura sem condições para a rota.' && det.notificacoes.some((n) => n.tipo === 'INDEFERIDA') && det.historico.some((h) => h.decisao === 'INDEFERIDA'), 'indeferida: motivo, histórico e aviso ao transportador', det);
    verificar((await J('GET', `/api/licencas/${li1}/pdf`, null, f)).s === 409, 'licença indeferida não se imprime');
    verificar((await J('PATCH', `/api/licencas/${li1}/estado`, { estado: 'AUTORIZADA' }, f)).s === 409, 'indeferida não volta atrás');
    r = await J('POST', '/api/licencas', { transportadorId: tid2, veiculoId: bus, rotaId: rLim, tipoLicenca: 'Transporte de Passageiros' }, f); const li2 = r.b.licencaId;
    verificar(r.s === 201, 'indeferida: a viatura fica livre para um novo pedido', r.b);
    for (const x of [li1, li2]) await J('DELETE', `/api/licencas/${x}`, null, f);

    console.log('\n[Licenças dos livros e renovação]');
    r = await J('POST', '/api/licencas/existente', { transportadorId: tid, veiculoId: cam, rotaId: rotas[2].id, tipoLicenca: 'Transporte de Cargas', numeroOficial: '0007/INIC./DPTC-CD/2025', dataEmissao: '2025-03-10' }, f);
    verificar(r.s === 201 && r.b.estado === 'ENTREGUE', 'licença do livro de Cargas (3 anos) entra entregue e válida', r.b);
    r = await J('POST', '/api/licencas/existente', { transportadorId: tid2, veiculoId: vencido, rotaId: rotas[3].id, tipoLicenca: 'Transporte de Passageiros', numeroOficial: '0099/INIC./DPTC-CD/2024', dataEmissao: '2024-01-15' }, f);
    verificar(r.s === 201 && r.b.estado === 'EXPIRADA', 'licença antiga do livro entra como expirada', r.b); const antiga = r.b.licencaId;
    verificar((await J('POST', `/api/licencas/${antiga}/renovar`, {}, f)).s === 409, 'não se renova com a inspecção vencida');
    await J('PATCH', `/api/veiculos/${vencido}`, { validadeInspecao: dia(300) }, f);
    r = await J('POST', `/api/licencas/${antiga}/renovar`, {}, f);
    verificar(r.s === 201 && r.b.tipoPedido === 'PRORROGACAO', 'licença expirada renova-se', r.b);
    det = (await J('GET', `/api/licencas/${r.b.licencaId}`, null, f)).b;
    verificar(det.numero_oficial === '0099/INIC./DPTC-CD/2024' && det.estado === 'EM_PREPARACAO', 'a renovação mantém o número original', det.numero_oficial);
    verificar((await J('GET', `/api/licencas/${antiga}`, null, f)).b.estado === 'RENOVADA', 'a licença anterior fica como renovada');

    console.log('\n[Registo à mão]');
    r = await J('POST', '/api/transportadores', { nome: 'Transportes Unidos, Lda', documentosEntregues: ['NUIT', 'ALVARA', 'SEGURO'] }, f);
    let tu = (await J('GET', `/api/transportadores/${r.b.transportadorId}`, null, f)).b;
    verificar(tu.tipo_pessoa === 'COLECTIVA' && tu.documentos_entregues === 'ALVARA,SEGURO,NUIT', 'empresa reconhecida pelo nome e documentos da lista da DPTC guardados', tu);
    verificar((await J('POST', '/api/transportadores', { nome: 'Teste Doc', documentosEntregues: ['XPTO'] }, f)).s === 400, 'documento desconhecido → 400');
    verificar((await J('PATCH', `/api/transportadores/${tu.id}`, { documentosEntregues: ['NUIT', 'ALVARA', 'SEGURO', 'LIVRETE', 'INSPECCAO'] }, f)).s === 200, 'marca mais documentos entregues');
    r = await J('PATCH', `/api/transportadores/${tu.id}`, { documentosEntregues: ['REQUERIMENTO', 'CERTIDAO', 'IDENTIFICACAO', 'NUIT'] }, f);
    tu = (await J('GET', `/api/transportadores/${tu.id}`, null, f)).b;
    verificar(r.s === 200 && tu.documentos_entregues === 'BI,ALVARA,NUIT', 'códigos da lista antiga são convertidos (certidão → alvará, identificação → B.I.)', tu.documentos_entregues);
    await J('DELETE', `/api/transportadores/${tu.id}`, null, f);
    verificar((await J('POST', '/api/transportadores/importar', { linhas: [{ nome: 'X' }] }, f)).s === 404, 'já não há importação: o registo é feito um a um');
    {
        const tt = await J('POST', '/api/transportadores', { nome: 'Teste Telefones', telefone: '+258 84 111 2233/82 444 5566/861112233' }, f);
        const ver = (await J('GET', `/api/transportadores/${tt.b.transportadorId}`, null, f)).b;
        verificar(tt.s === 201 && (ver.telefone || ver.transportador?.telefone) === '841112233/824445566/861112233', 'três telefones (Vodacom, Tmcel, Movitel) guardados', ver.telefone || ver.transportador?.telefone);
        const mau = await J('POST', '/api/transportadores', { nome: 'Telefone Errado', telefone: '881234567' }, f);
        verificar(mau.s === 400 && /Vodacom/.test(mau.b.mensagem), 'número com prefixo que não é de operadora é recusado', mau.b);
        await J('DELETE', `/api/transportadores/${tt.b.transportadorId}?confirmar=1`, null, f);
    }
    r = await J('POST', '/api/transportadores', { nome: 'José Abudo', distrito: 'Chiúre', telefone: '868112233', numeroProcesso: 'LV-08/112' }, f);
    verificar(r.s === 201 && (await J('GET', '/api/transportadores', null, f)).b.length === 3, 'regista um transportador a partir do dossier', r.b);
    r = await J('POST', '/api/veiculos', { transportadorId: r.b.transportadorId, matricula: 'MMB-112-MP', tipo: 'Autocarro', capacidade: 30 }, f);
    verificar(r.s === 201, 'depois regista as viaturas dele', r.b);

    console.log('\n[Contas do pessoal]');
    verificar((await J('GET', '/api/utilizadores', null, f)).s === 403, 'só o Administrador gere contas');
    r = await J('POST', '/api/utilizadores', { nome: 'Carlos Técnico', email: 'carlos@dptc.test', perfil: 'Funcionário de Licenciamento' }, a);
    verificar(r.s === 201 && r.b.senhaTemporaria, 'Administrador cria conta com palavra-passe temporária', r.b);
    verificar(/^[a-hj-km-np-z]{4}\d{4}$/.test(r.b.senhaTemporaria), 'a temporária é fácil de escrever (4 letras + 4 algarismos)', r.b.senhaTemporaria);
    verificar(!!(await entrar('Carlos@DPTC.test', ` ${r.b.senhaTemporaria} `)), 'entra com o e-mail em maiúsculas e espaços colados à palavra-passe');
    const c = await entrar('carlos@dptc.test', r.b.senhaTemporaria);
    verificar(!!c, 'a conta nova entra com a temporária');
    const actC = (await J('GET', '/api/admin/atividades', null, c)).b;
    verificar(actC.length >= 1 && actC.every((x) => x.utilizador === 'Carlos Técnico'), 'o Funcionário vê só a sua actividade', actC.slice(0, 3));
    const actA = (await J('GET', '/api/admin/atividades', null, a)).b;
    verificar(actA.some((x) => x.utilizador === 'Carlos Técnico') && actA.some((x) => x.utilizador !== 'Carlos Técnico'), 'o Administrador vê a actividade de todos');
    const actD = (await J('GET', '/api/admin/atividades', null, d)).b;
    verificar(Array.isArray(actD) && actD.every((x) => x.utilizador_id === actD[0].utilizador_id) && !actD.some((x) => x.utilizador === 'Carlos Técnico'), 'o Director vê só a sua actividade');
    const alheia = actA.find((x) => x.utilizador !== 'Carlos Técnico');
    verificar((await J('DELETE', `/api/admin/atividades/${alheia.id}`, null, c)).s === 404, 'o Funcionário não apaga actividade de outra conta');
    verificar((await J('DELETE', `/api/admin/atividades/${actC[0].id}`, null, c)).s === 200, 'o Funcionário apaga um registo da sua actividade');
    const rLimpa = await J('DELETE', '/api/admin/atividades', null, c);
    verificar(rLimpa.s === 200 && (await J('GET', '/api/admin/atividades', null, c)).b.length === 0, 'o Funcionário limpa só a sua actividade', rLimpa.b);
    verificar((await J('GET', '/api/admin/atividades', null, a)).b.some((x) => x.id === alheia.id), 'a actividade das outras contas fica intacta');
    verificar((await J('POST', '/api/auth/alterar-senha', { atual: r.b.senhaTemporaria, nova: 'Carlos#2026x' }, c)).s === 200, 'a pessoa altera a sua palavra-passe');
    verificar((await J('GET', '/api/rotas', null, c)).s === 401, 'alterar a palavra-passe termina a sessão');
    const lista = (await J('GET', '/api/utilizadores', null, a)).b; const carlos = lista.find((u) => u.email === 'carlos@dptc.test');
    const c2 = await entrar('carlos@dptc.test', 'Carlos#2026x');
    await J('PATCH', `/api/utilizadores/${carlos.id}`, { estado: 'BLOQUEADO' }, a);
    verificar((await J('GET', '/api/rotas', null, c2)).s === 401, 'bloquear a conta corta a sessão de imediato');
    verificar((await J('POST', '/api/auth/login', { username: 'carlos@dptc.test', password: 'Carlos#2026x' })).s === 403, 'conta bloqueada não entra');

    console.log('\n[Sem ATROCAD nem saídas nesta fase]');
    verificar((await J('POST', '/api/utilizadores', { nome: 'Fiscal ATROCAD', email: 'atrocad@teste.mz', perfil: 'ATROCAD (consulta)' }, a)).s === 400, 'já não se criam contas ATROCAD');
    verificar((await J('GET', '/api/saidas', null, f)).s === 404, 'o módulo de saídas foi retirado');

    console.log('\n[Painel]');
    r = await J('GET', '/api/admin/estatisticas', null, d);
    verificar(r.s === 200 && r.b.licencasValidas === 3 && r.b.transportadores === 3 && r.b.emPreparacao === 1 && r.b.entregues === 2 && r.b.notificacoesNaoEntregues === 4, 'estatísticas coerentes', r.b);
    r = await J('GET', '/api/notificacoes?estado=NAO_ENTREGUE', null, f);
    verificar(r.s === 200 && r.b.length === 4, 'lista de notificações por entregar', r.b);
    const ficha = (await J('GET', `/api/transportadores/${tid}`, null, d)).b;
    verificar(ficha.veiculos.length === 2 && ficha.licencas.length === 2, 'ficha do transportador com veículos e licenças');
    r = await J('DELETE', `/api/transportadores/${tid}`, null, f);
    verificar(r.s === 409 && r.b.precisaConfirmar && r.b.veiculos === 2, 'eliminar transportador com histórico pede confirmação', r.b);

    console.log('\n[Relatórios em PDF]');
    for (const tipo of ['geral', 'licencas', 'emitidas', 'capacidade', 'prazo', 'transportadores', 'veiculos', 'rotas']) {
        r = await J('GET', `/api/relatorios/pdf?tipo=${tipo}`, null, d);
        verificar(r.s === 200 && r.h.get('content-type') === 'application/pdf' && r.b > 1500, `relatório ${tipo} em PDF`, r.s);
    }
    verificar((await J('GET', '/api/relatorios/pdf?tipo=licencas&estado=validas', null, d)).s === 200, 'o Director baixa a lista de licenças válidas');
    for (const tipo of ['capacidade', 'emitidas', 'prazo', 'rotas', 'veiculos']) {
        r = await J('GET', `/api/relatorios/pdf?tipo=${tipo}&de=${dia(-30)}&ate=${dia(0)}`, null, f);
        verificar(r.s === 200 && r.h.get('content-type') === 'application/pdf', `o chefe (perfil Funcionário) baixa o relatório ${tipo}`, r.s);
    }
    verificar((await J('GET', '/api/relatorios/pdf')).s === 401, 'sem sessão não há relatório');

    console.log('\n[Editar e eliminar]');
    const lics = (await J('GET', '/api/licencas', null, f)).b;
    const lv = lics.find((x) => ['EM_PREPARACAO', 'AUTORIZADA', 'DISPONIVEL', 'ENTREGUE'].includes(x.estado));
    r = await J('PATCH', `/api/licencas/${lv.id}`, { observacoes: 'Corrigido', assinadaPor: 'O Director Provincial' }, f);
    verificar(r.s === 200, 'edita os dados de uma licença', r.b);
    verificar((await J('GET', `/api/licencas/${lv.id}`, null, f)).b.historico.some((h) => h.decisao === 'EDITADA'), 'a edição fica no histórico da licença');
    verificar((await J('PATCH', `/api/licencas/${lv.id}`, { validade: '2000-01-01', dataEmissao: '2001-01-01' }, f)).s === 400, 'validade antes da emissão → 400');
    verificar((await J('PATCH', `/api/licencas/${lv.id}`, { observacoes: 'x' }, d)).s === 403, 'o Director não edita licenças');
    r = await J('POST', '/api/rotas', { codigo: 'R-30', origem: 'Pemba', destino: 'Teste', distancia: 5 }, f);
    verificar((await J('DELETE', `/api/rotas/${r.b.rotaId}`, null, f)).s === 200, 'elimina uma rota sem licenças');
    verificar((await J('DELETE', `/api/rotas/${lv.rota_id}`, null, f)).s === 409, 'não elimina rota com viaturas licenciadas');
    verificar((await J('DELETE', `/api/licencas/${lv.id}`, null, f)).s === 200, 'elimina uma licença');
    verificar((await J('GET', `/api/licencas/${lv.id}`, null, f)).s === 404, 'a licença eliminada já não existe');
    r = await J('DELETE', `/api/veiculos/${vid}`, null, f);
    verificar(r.s === 200 || (r.s === 409 && r.b.precisaConfirmar), 'eliminar viatura: apaga ou pede confirmação', r.b);
    verificar((await J('DELETE', `/api/transportadores/${tid}?confirmar=1`, null, f)).s === 200, 'com confirmação elimina o transportador, as viaturas e as licenças');
    verificar((await J('GET', `/api/veiculos?transportadorId=${tid}`, null, f)).b.length === 0, 'as viaturas do transportador eliminado saíram');
    const contas = (await J('GET', '/api/utilizadores', null, a)).b;
    const eu = contas.find((u) => u.email === 'admin@sigetran.gov.mz'), dir = contas.find((u) => u.email === 'director@dptc.test');
    verificar((await J('DELETE', `/api/utilizadores/${eu.id}`, null, a)).s === 409, 'o Administrador não elimina a própria conta');
    verificar((await J('DELETE', `/api/utilizadores/${dir.id}`, null, a)).s === 200, 'o Administrador elimina uma conta');
    verificar((await J('GET', '/api/admin/estatisticas', null, d)).s === 401, 'a sessão da conta eliminada deixa de valer');
    const nts = (await J('GET', '/api/notificacoes', null, f)).b;
    if (nts.length) verificar((await J('DELETE', `/api/notificacoes/${nts[0].id}`, null, f)).s === 200, 'elimina um registo de notificação');

    console.log('\n[Licenças por mês e ficha]');
    r = await J('GET', '/api/admin/estatisticas', null, a);
    verificar(r.b.receitasMes === undefined && r.b.porMes.length === 12 && r.b.porMes[new Date().getMonth()].emitidas >= 1, 'o painel tem as licenças por mês (sem receitas)', { pm: r.b.porMes && r.b.porMes[new Date().getMonth()] });
    const tFicha = (await J('GET', '/api/transportadores', null, f)).b[0];
    r = await J('GET', `/api/relatorios/ficha/${tFicha.id}`, null, f);
    verificar(r.s === 200 && r.h.get('content-type') === 'application/pdf' && r.b > 1500, 'ficha do transportador em PDF', r.s);
    verificar((await J('GET', '/api/relatorios/ficha/999999', null, f)).s === 404, 'ficha de transportador inexistente → 404');

    console.log('\n[Cópias de segurança]');
    verificar((await J('GET', '/api/admin/copia', null, f)).s === 403, 'só o Administrador faz cópias');
    let x = await fetch(`${B}/api/admin/copia`, { headers: { Authorization: `Bearer ${a}` } });
    const copiaTxt = await x.text(); const copia = JSON.parse(copiaTxt);
    verificar(x.status === 200 && copia.sistema === 'SIGETRAN' && copia.tabelas.licencas.length > 0 && copia.tabelas.utilizadores.length > 0, 'descarrega a cópia com todos os dados', copia.registos);
    r = await J('GET', '/api/admin/copias', null, a);
    verificar(r.s === 200 && r.b.ultimaCopia && r.b.copiaEmFalta === false && Array.isArray(r.b.automaticas), 'regista quando foi feita a cópia', r.b);
    verificar((await J('GET', '/api/admin/estatisticas', null, a)).b.copiaEmFalta === false, 'o painel sabe quando foi a última cópia');
    const antesN = (await J('GET', '/api/transportadores', null, f)).b.length;
    await J('POST', '/api/transportadores', { nome: 'Registo depois da cópia' }, f);
    verificar((await J('GET', '/api/transportadores', null, f)).b.length === antesN + 1, 'novo registo depois da cópia');
    const repor = (corpo, tk) => fetch(`${B}/api/admin/copia/repor`, { method: 'POST', headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/octet-stream' }, body: corpo });
    verificar((await repor('{"x":1}', a)).status === 400, 'recusa ficheiros que não são cópias do SIGETRAN');
    verificar((await repor(JSON.stringify({ ...copia, tabelas: { ...copia.tabelas, utilizadores: [] } }), a)).status === 400, 'recusa cópias sem Administrador (evita ficar sem acesso)');
    verificar((await repor(copiaTxt, f)).status === 403, 'o Funcionário não repõe cópias');
    x = await repor(copiaTxt, a);
    const rep = await x.json();
    verificar(x.status === 200 && rep.copiaAnterior, 'repõe os dados e guarda antes o estado actual', rep);
    verificar((await J('GET', '/api/transportadores', null, f)).b.length === antesN, 'o registo feito depois da cópia desapareceu (dados como na cópia)');
    const lc = copia.tabelas.licencas[0];
    r = await J('GET', `/api/licencas/${lc.id}`, null, f);
    verificar(r.s === 200 && r.b.numero_oficial === lc.numero_oficial && (await J('GET', '/api/licencas', null, f)).b.length === copia.tabelas.licencas.length, 'as licenças voltaram iguais', r.b);
}

const srv = spawn(process.execPath, [path.join(__dirname, 'serve.js')], { env: { ...process.env, PORT: PORTA, BACKUPS_DIR: require('fs').mkdtempSync(path.join(require('os').tmpdir(), 'sigetran-copias-')) }, stdio: ['ignore', 'pipe', 'pipe'] });
let saida = '';
srv.stdout.on('data', (x) => { saida += x; if (saida.includes('SERVIDOR DE TESTE PRONTO') && !srv.iniciado) { srv.iniciado = true; correr(); } });
srv.stderr.on('data', (x) => process.stderr.write(x));
setTimeout(() => { if (!srv.iniciado) { console.error('O servidor de teste não arrancou.\n' + saida); srv.kill(); process.exit(1); } }, 20000);
async function correr() {
    try { await testes(); } catch (e) { falhas++; console.error('ERRO', e); }
    console.log(`\n${ok} passaram, ${falhas} falharam.`);
    srv.kill(); process.exit(falhas ? 1 : 0);
}