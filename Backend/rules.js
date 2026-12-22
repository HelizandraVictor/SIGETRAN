// rules.js — regras de negócio partilhadas (perfis, estados, compatibilidades)

// Perfis (valores que vão no JWT). O SIGETRAN é de uso INTERNO: só o pessoal da DPTC tem conta.
const PERFIS = {
    ADMIN: 'Administrador',
    LICENCIAMENTO: 'Funcionário de Licenciamento',
    DIRECTOR: 'Director'             // consulta e relatórios
};
const PERFIS_STAFF = [PERFIS.ADMIN, PERFIS.LICENCIAMENTO, PERFIS.DIRECTOR];          // pessoal da DPTC
const PERFIS_LEITURA = PERFIS_STAFF;                                                 // quem pode consultar a base de dados
const PERFIS_CADASTRO = [PERFIS.ADMIN, PERFIS.LICENCIAMENTO];   // registam transportadores, veículos, rotas e licenças
const PERFIS_LICENCIAMENTO = PERFIS_CADASTRO;
const PERFIS_ROTAS = PERFIS_CADASTRO;

// Converte o valor guardado na BD para o perfil usado na aplicação (null = sem acesso: contas antigas de operador)
function perfilDaBd(valor) {
    const p = String(valor || '').toUpperCase();
    if (p === 'ADMIN' || p === 'ADMINISTRADOR') return PERFIS.ADMIN;
    if (p.includes('DIRECT')) return PERFIS.DIRECTOR;
    if (p.includes('LICEN') || p.includes('ROTA') || p.includes('FUNCION')) return PERFIS.LICENCIAMENTO;
    return null;
}

// Valor a gravar na BD para cada perfil
const PERFIL_PARA_BD = {
    [PERFIS.ADMIN]: 'ADMIN',
    [PERFIS.LICENCIAMENTO]: 'LICENCIAMENTO',
    [PERFIS.DIRECTOR]: 'DIRECTOR'
};

// ---- Estados da licença ----
// Circuito da DPTC (prazo máximo de 48 horas desde o registo até à decisão):
//   EM_PREPARACAO (pedido em análise) → aprovação registada pelo funcionário num só passo:
//     parecer do Chefe do Departamento dos Transportes e Segurança + despacho do Director Provincial
//     → AUTORIZADA (imprimir a licença)  |  → INDEFERIDA (com motivo)
//   AUTORIZADA → DISPONIVEL (o transportador é notificado) → ENTREGUE (levantada)
//   EXPIRADA: automático quando a validade termina.  RENOVADA: substituída por uma renovação.  ANULADA: revogada (com motivo).
const TRANSICOES = {
    EM_PREPARACAO: ['AUTORIZADA', 'INDEFERIDA', 'ANULADA'],
    AUTORIZADA: ['DISPONIVEL', 'ENTREGUE', 'ANULADA'],
    DISPONIVEL: ['ENTREGUE', 'ANULADA'],
    ENTREGUE: ['ANULADA']
};
const ESTADOS_VALIDOS = ['EM_PREPARACAO', 'AUTORIZADA', 'DISPONIVEL', 'ENTREGUE', 'EXPIRADA', 'RENOVADA', 'INDEFERIDA', 'ANULADA'];
const ESTADOS_EM_APROVACAO = ['EM_PREPARACAO'];                                          // contam para o prazo de 48 horas
const ESTADOS_EM_CURSO = ['EM_PREPARACAO', 'AUTORIZADA', 'DISPONIVEL']; // ainda não chegou às mãos do transportador
const ESTADOS_VIGENTES = [...ESTADOS_EM_CURSO, 'ENTREGUE'];                              // ocupam o veículo e a rota enquanto a validade durar
const ESTADOS_IMPRIMIVEIS = ['AUTORIZADA', 'DISPONIVEL', 'ENTREGUE'];                    // só depois do despacho do Director
const ESTADOS_COM_MOTIVO = ['ANULADA', 'INDEFERIDA'];
const SQL_ESTADOS_VIGENTES = `(${ESTADOS_VIGENTES.map((e) => `'${e}'`).join(', ')})`;
const PRAZO_HORAS = 48; // prazo máximo do processo de licenciamento na DPTC

// Quem pode mudar o estado: o Funcionário de Licenciamento e o Administrador (o Director só consulta)
function podeTransitar(perfil) {
    return perfil === PERFIS.ADMIN || perfil === PERFIS.LICENCIAMENTO;
}

function normalizarEstado(valor) {
    const v = String(valor || '').trim().toUpperCase().replace(/\s+/g, '_').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    // estados das versões anteriores (com aprovação do Director / portal do operador) → estados actuais
    const mapa = {
        AGUARDA_DIRECTOR: 'EM_PREPARACAO', RECEBIDO: 'EM_PREPARACAO', EM_ANALISE: 'EM_PREPARACAO', ANALISE: 'EM_PREPARACAO', PENDENTE: 'EM_PREPARACAO',
        APROVADA: 'DISPONIVEL', APROVADO: 'DISPONIVEL', EMITIDA: 'ENTREGUE', REJEITADA: 'ANULADA', REJEITADO: 'ANULADA', ANULADO: 'ANULADA'
    };
    return mapa[v] || v;
}

// ---- Datas (formato AAAA-MM-DD) ----
function dia(v) {
    if (!v) return '';
    if (v instanceof Date) {
        const p = (n) => String(n).padStart(2, '0');
        return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
    }
    return String(v).slice(0, 10);
}
const dataValida = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(`${s}T00:00:00`).getTime());
// Uma data está expirada depois do fim desse dia
function expirado(valor) {
    const d = dia(valor);
    if (!d) return false;
    const fim = new Date(`${d}T23:59:59`);
    return isNaN(fim.getTime()) || fim < new Date();
}
function diasAte(valor) {
    const d = dia(valor);
    if (!d) return null;
    const alvo = new Date(`${d}T23:59:59`);
    return Math.ceil((alvo - new Date()) / 86400000);
}

// ---- Veículos e licenças ----
const TIPOS_VEICULO = ['Minibus', 'Autocarro', 'Camiao', 'Ligeiro'];
// Tipos de licença exigidos pela DPTC (aviso "Requisitos para o exercício de actividade de transporte", Março 2025)
const TIPOS_LICENCA = ['Transporte de Passageiros', 'Transporte de Cargas', 'Autorização de Trabalhadores', 'Transporte Ocasional'];
// Tipo de pedido: licença nova ou prorrogação (renovação) de uma anterior do mesmo veículo/tipo
const TIPOS_PEDIDO = ['INICIAL', 'PRORROGACAO'];
const DISTRITOS = ['Ancuabe', 'Balama', 'Chiúre', 'Ibo', 'Macomia', 'Mecúfi', 'Meluco', 'Metuge', 'Mocímboa da Praia', 'Montepuez', 'Mueda', 'Muidumbe', 'Namuno', 'Nangade', 'Palma', 'Pemba', 'Quissanga'];

// Validade de cada tipo de licença (informação da DPTC: decretos): Passageiros 1 ano, Cargas 3 anos, Trabalhadores 1 ano, Ocasional 7 dias
const VALIDADE_POR_TIPO = {
    'Transporte de Passageiros': { anos: 1, rotulo: '1 ano' },
    'Transporte de Cargas': { anos: 3, rotulo: '3 anos' },
    'Autorização de Trabalhadores': { anos: 1, rotulo: '1 ano' },
    'Transporte Ocasional': { dias: 7, rotulo: '7 dias' }
};
function rotuloValidade(tipo) { return (VALIDADE_POR_TIPO[tipo] || VALIDADE_POR_TIPO['Transporte de Passageiros']).rotulo; }
// Data de fim de validade (AAAA-MM-DD) para uma licença do tipo indicado, emitida em `desde`
function calcularValidade(tipo, desde = new Date()) {
    const r = VALIDADE_POR_TIPO[tipo] || VALIDADE_POR_TIPO['Transporte de Passageiros'];
    const d = new Date(desde.getFullYear(), desde.getMonth(), desde.getDate());
    if (r.dias) d.setDate(d.getDate() + r.dias);
    else {
        const mes = d.getMonth(); d.setFullYear(d.getFullYear() + r.anos);
        if (d.getMonth() !== mes) d.setDate(0); // 29 de Fevereiro → 28
    }
    return dia(d);
}

// Número oficial da licença: NNNN/INIC./DPTC-CD/AAAA (sequencial por tipo de licença e por ano)
const SUFIXO_NUMERO = '/INIC./DPTC-CD/';
function formatarNumeroOficial(seq, ano) { return `${String(seq).padStart(4, '0')}${SUFIXO_NUMERO}${ano}`; }
function sequenciaDoNumero(n) { const m = /^(\d+)\/INIC\.\/DPTC-CD\/\d{4}$/.exec(String(n || '')); return m ? Number(m[1]) : 0; }

const semAcentos = (v) => String(v || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function normalizarTipoVeiculo(v) {
    const s = semAcentos(v);
    if (s.startsWith('minibus') || s.includes('chapa')) return 'Minibus';
    if (s.startsWith('autocarro')) return 'Autocarro';
    if (s.startsWith('camiao') || s.startsWith('camion') || s === 'carga') return 'Camiao';
    if (s.startsWith('ligeiro')) return 'Ligeiro';
    return null;
}
// Só devolve tipos que se podem pedir hoje. ("Misto" já não existe no aviso da DPTC; pedidos antigos mantêm o valor na BD.)
function normalizarTipoLicenca(v) {
    const s = semAcentos(v);
    if (s === 'transporte de passageiros' || s === 'passageiros') return 'Transporte de Passageiros';
    if (s === 'transporte de cargas' || s === 'carga' || s === 'cargas' || s === 'carga nacional' || s === 'transporte de carga nacional') return 'Transporte de Cargas';
    if (s === 'autorizacao de trabalhadores' || s === 'trabalhadores') return 'Autorização de Trabalhadores';
    if (s === 'transporte ocasional' || s === 'ocasional' || s === 'autorizacao para transporte ocasional') return 'Transporte Ocasional';
    return null;
}

// Que veículos podem ter cada tipo de licença (a confirmar com a DPTC — ver questionário)
const VEICULOS_POR_LICENCA = {
    'Transporte de Passageiros': ['Minibus', 'Autocarro', 'Ligeiro'],
    'Transporte de Cargas': ['Camiao'],
    'Autorização de Trabalhadores': ['Minibus', 'Autocarro'],
    'Transporte Ocasional': ['Minibus', 'Autocarro', 'Camiao', 'Ligeiro']
};
const ROTULO_VEICULO = { Minibus: 'Minibus', Autocarro: 'Autocarro', Camiao: 'Camião', Ligeiro: 'Ligeiro' };

// Que tipo de licença é aceite em cada tipo de rota
function rotaAceitaLicenca(tipoRota, tipoLicenca) {
    const r = String(tipoRota || 'Passageiros/Carga').toLowerCase();
    if (tipoLicenca === 'Transporte Ocasional') return true;
    if (r === 'passageiros') return tipoLicenca === 'Transporte de Passageiros' || tipoLicenca === 'Autorização de Trabalhadores';
    if (r === 'carga') return tipoLicenca === 'Transporte de Cargas';
    return true; // 'misto' e 'passageiros/carga'
}

const SQL_ROTA = "NULLIF(CONCAT_WS(' - ', r.origem, r.destino), '')";

// NUIT moçambicano: 9 dígitos
const nuitValido = (v) => /^\d{9}$/.test(String(v || ''));
const semAcentosRegra = (v) => String(v || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function normalizarDistrito(v) {
    const s = semAcentosRegra(v);
    return DISTRITOS.find((d) => semAcentosRegra(d) === s) || null;
}
// Documentos exigidos pela DPTC para o exercício da actividade de transporte de passageiros, carga nacional
// e autorização de trabalhadores (lista oficial da Direcção). O B.I. é só para pessoa singular; o Alvará só para empresa.
const DOCUMENTOS_EXIGIDOS = {
    BI: 'Fotocópia do B.I. autenticada (pessoa singular)',
    ALVARA: 'Fotocópia do Alvará autenticada (empresa)',
    LIVRETE: 'Fotocópia do Livrete e Título de Registo de Propriedade ou equivalente, autenticados',
    INSPECCAO: 'Fotocópia da Inspecção',
    SEGURO: 'Fotocópia da Apólice de Seguro',
    NUIT: 'NUIT'
};
// Códigos da lista antiga → novos (os que já não são pedidos desaparecem)
const DOCUMENTOS_ANTIGOS = { IDENTIFICACAO: 'BI', CERTIDAO: 'ALVARA', REQUERIMENTO: null, RESIDENCIA: null };
// Documentos que contam para um transportador (singular: B.I.; empresa: Alvará)
const documentosExigidosPara = (tipoPessoa) => {
    const empresa = String(tipoPessoa || '').toUpperCase().startsWith('COLEC');
    return Object.keys(DOCUMENTOS_EXIGIDOS).filter((c) => (c === 'BI' ? !empresa : c === 'ALVARA' ? empresa : true));
};
// Empresa reconhecida pelo nome (Lda, S.A., Sociedade, Cooperativa...): define se a certidão comercial é exigida
const pareceEmpresa = (nome) => /\b(lda|limitada|s\.?\s?a\.?|sarl|sociedade|cooperativa|associa[cç][aã]o|empresa|e\.?\s?i\.?)\s*$|\b(lda|limitada|sociedade|cooperativa)\b/i.test(String(nome || '').trim());
function normalizarTipoPessoa(v) {
    const s = semAcentosRegra(v);
    if (!s) return 'SINGULAR';
    if (s.startsWith('colect') || s.startsWith('colet') || s.startsWith('empresa') || s === 'c') return 'COLECTIVA';
    if (s.startsWith('singular') || s === 's') return 'SINGULAR';
    return null;
}

// Operadoras móveis de Moçambique e prefixos (9 algarismos, sem o +258)
const OPERADORAS = { VODACOM: { nome: 'Vodacom', prefixos: ['84', '85'] }, TMCEL: { nome: 'Tmcel', prefixos: ['82', '83'] }, MOVITEL: { nome: 'Movitel', prefixos: ['86', '87'] } };
function operadoraDe(numero) {
    const p = String(numero || '').slice(0, 2);
    return Object.keys(OPERADORAS).find((k) => OPERADORAS[k].prefixos.includes(p)) || null;
}
// Normaliza um número moçambicano: tira espaços/traços e o indicativo 258. Devolve 9 algarismos ou null.
function normalizarTelefone(t) {
    let d = String(t || '').replace(/\D/g, '');
    if (d.length === 12 && d.startsWith('258')) d = d.slice(3);
    return /^8[2-7]\d{7}$/.test(d) ? d : null;
}

module.exports = {
    OPERADORAS, operadoraDe, normalizarTelefone,
    PERFIS, PERFIS_STAFF, PERFIS_LEITURA, PERFIS_CADASTRO, podeTransitar, PERFIS_LICENCIAMENTO, PERFIS_ROTAS, perfilDaBd, PERFIL_PARA_BD,
    TRANSICOES, ESTADOS_VALIDOS, ESTADOS_EM_APROVACAO, ESTADOS_IMPRIMIVEIS, PRAZO_HORAS, ESTADOS_EM_CURSO, ESTADOS_VIGENTES, ESTADOS_COM_MOTIVO, SQL_ESTADOS_VIGENTES, normalizarEstado,
    DISTRITOS, normalizarDistrito, normalizarTipoPessoa, nuitValido, DOCUMENTOS_EXIGIDOS, DOCUMENTOS_ANTIGOS, documentosExigidosPara, pareceEmpresa,
    dia, dataValida, expirado, diasAte,
    SUFIXO_NUMERO, formatarNumeroOficial, sequenciaDoNumero,
    VALIDADE_POR_TIPO, rotuloValidade, calcularValidade,
    TIPOS_VEICULO, TIPOS_LICENCA, TIPOS_PEDIDO, normalizarTipoVeiculo, normalizarTipoLicenca,
    VEICULOS_POR_LICENCA, ROTULO_VEICULO, rotaAceitaLicenca, SQL_ROTA
};