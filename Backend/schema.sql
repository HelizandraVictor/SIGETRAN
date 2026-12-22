-- =========================================================
-- SIGETRAN — Schema da base de dados (MySQL 8.0+ / MariaDB 10.5+)
-- Província de Cabo Delgado · DPTC — SISTEMA DE USO INTERNO
--
-- O SIGETRAN é usado só pelo pessoal da DPTC (Administrador, Funcionário de Licenciamento, Director).
-- Os transportadores NÃO têm conta: são registos introduzidos pela DPTC (a partir dos livros/manuais existentes).
-- É a DPTC que atribui as rotas: a atribuição de uma rota a um veículo é a própria licença.
--
-- FONTE ÚNICA do esquema: o servidor lê este ficheiro no arranque (Backend/migrations.js),
-- cria o que falta e adapta tabelas de versões antigas SEM apagar dados.
-- A conta de Administrador NÃO é criada aqui: o servidor cria-a no primeiro arranque (ADMIN_EMAIL / ADMIN_PASSWORD do .env).
-- =========================================================

CREATE DATABASE IF NOT EXISTS sigetran_db DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE sigetran_db;

-- 1. UTILIZADORES — só pessoal da DPTC: ADMIN | LICENCIAMENTO (Funcionário) | DIRECTOR
CREATE TABLE IF NOT EXISTS utilizadores (
    id                 INT AUTO_INCREMENT PRIMARY KEY,
    nome               VARCHAR(150) NOT NULL,
    username           VARCHAR(100) NULL UNIQUE,
    email              VARCHAR(150) NOT NULL UNIQUE,
    telefone           VARCHAR(30)  NULL,
    password           VARCHAR(255) NOT NULL,
    perfil             VARCHAR(40)  NOT NULL DEFAULT 'LICENCIAMENTO',
    estado             VARCHAR(20)  NOT NULL DEFAULT 'ATIVO',        -- ATIVO | BLOQUEADO
    codigo_verificacao VARCHAR(64)  NULL,                            -- recuperação da palavra-passe (HMAC do código, nunca em claro)
    codigo_expira      DATETIME     NULL,
    codigo_tentativas  INT          NOT NULL DEFAULT 0,
    token_versao       INT          NOT NULL DEFAULT 0,              -- aumenta no logout e ao mudar a palavra-passe: invalida os tokens antigos
    criado_em          TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. TRANSPORTADORES — operadores de transporte registados pela DPTC (pessoa singular ou colectiva)
CREATE TABLE IF NOT EXISTS transportadores (
    id               INT AUTO_INCREMENT PRIMARY KEY,
    nome             VARCHAR(150) NOT NULL,                          -- nome completo ou razão social
    tipo_pessoa      VARCHAR(20)  NOT NULL DEFAULT 'SINGULAR',       -- SINGULAR | COLECTIVA
    nuit             VARCHAR(9)   NULL UNIQUE,
    documento_tipo   VARCHAR(30)  NULL,                              -- (versões antigas) tipo do documento de identificação
    documento_numero VARCHAR(40)  NULL,                              -- n.º do BI / DIRE / passaporte (ou da certidão, nas empresas)
    documentos_entregues VARCHAR(255) NULL,                          -- documentos apresentados: REQUERIMENTO,IDENTIFICACAO,NUIT,...
    telefone         VARCHAR(30)  NULL,
    email            VARCHAR(150) NULL,                              -- opcional: avisos de licença emitida / a expirar
    morada           VARCHAR(255) NULL,
    distrito         VARCHAR(60)  NULL,
    numero_processo  VARCHAR(40)  NULL,                              -- n.º do dossier / processo do transportador na DPTC
    observacoes      TEXT NULL,
    estado           VARCHAR(20)  NOT NULL DEFAULT 'ATIVO',          -- ATIVO | INATIVO
    criado_por       INT NULL,
    criado_em        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_transportador_nome (nome),
    KEY idx_transportador_distrito (distrito)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. VEÍCULOS — cada veículo pertence a um transportador
CREATE TABLE IF NOT EXISTS veiculos (
    id                INT AUTO_INCREMENT PRIMARY KEY,
    transportador_id  INT NULL,
    matricula         VARCHAR(20)  NOT NULL UNIQUE,
    tipo              VARCHAR(30)  NOT NULL,                         -- Minibus | Autocarro | Camiao | Ligeiro
    marca             VARCHAR(100) NULL,
    modelo            VARCHAR(100) NULL,
    capacidade        INT          NULL,                             -- lotação (lugares sentados)
    carga_liquida     DECIMAL(10,2) NULL,                            -- toneladas (camiões)
    validade_inspecao DATE         NULL,
    seguradora        VARCHAR(100) NULL,
    validade_seguro   DATE         NULL,
    observacoes       TEXT NULL,
    criado_por        INT NULL,
    criado_em         TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_veiculo_transportador (transportador_id),
    FOREIGN KEY (transportador_id) REFERENCES transportadores(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. ROTAS — criadas e geridas pela DPTC (malha de Cabo Delgado, INE 2024)
CREATE TABLE IF NOT EXISTS rotas (
    id                         INT AUTO_INCREMENT PRIMARY KEY,
    codigo                     VARCHAR(20)  NOT NULL UNIQUE,
    origem                     VARCHAR(100) NOT NULL,
    destino                    VARCHAR(100) NOT NULL,
    distancia                  DECIMAL(10,2) NULL,
    tipo                       VARCHAR(30)  NOT NULL DEFAULT 'Passageiros/Carga',   -- Passageiros | Carga | Passageiros/Carga | Misto
    requer_transporte_maritimo TINYINT(1)   NOT NULL DEFAULT 0,
    observacoes_ine            TEXT NULL,
    estado                     VARCHAR(20)  NOT NULL DEFAULT 'Ativa',               -- Ativa | Inativa | Pendente
    estado_vias                VARCHAR(20)  NULL,                                   -- Boa | Razoável | Degradada
    fluxo_passageiros          VARCHAR(20)  NULL,                                   -- Baixo | Médio | Alto
    seguranca                  VARCHAR(20)  NULL,                                   -- Segura | Atenção | Risco
    trecho_registado           VARCHAR(255) NULL,                                   -- troço onde o registo é válido
    limite_veiculos            INT          NULL,                                   -- n.º máximo de veículos licenciados na rota (vazio = sem limite)
    criado_em                  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. LICENÇAS / ATRIBUIÇÃO DE ROTAS — uma licença = um veículo de um transportador autorizado numa rota
--    EM_PREPARACAO (em análise) → aprovação (parecer do Chefe do DTS + despacho do Director, num só registo) → AUTORIZADA
--    → DISPONIVEL (o transportador é avisado) → ENTREGUE → EXPIRADA (automático). Prazo: 48 horas até à decisão.
--    INDEFERIDA: pedido não autorizado, com motivo
--    RENOVADA: substituída por uma renovação, que mantém o número   |   ANULADA: revogada pela DPTC, com motivo
--    Licenças dos livros (origem = LIVRO) entram como ENTREGUE (ou EXPIRADA) com o número que já têm.
CREATE TABLE IF NOT EXISTS licencas (
    id               INT AUTO_INCREMENT PRIMARY KEY,
    referencia       VARCHAR(100) NOT NULL UNIQUE,
    transportador_id INT NULL,
    veiculo_id       INT NULL,
    rota_id          INT NULL,
    tipo_licenca     VARCHAR(100) NOT NULL,                           -- Transporte de Passageiros | Transporte de Cargas | Autorização de Trabalhadores | Transporte Ocasional
    tipo_pedido      VARCHAR(15)  NOT NULL DEFAULT 'INICIAL',         -- INICIAL | PRORROGACAO (renovação: mantém o número oficial)
    origem           VARCHAR(10)  NOT NULL DEFAULT 'SISTEMA',         -- SISTEMA | LIVRO (registada a partir dos livros da DPTC)
    estado           VARCHAR(20)  NOT NULL DEFAULT 'EM_PREPARACAO',   -- EM_PREPARACAO · AUTORIZADA · DISPONIVEL · ENTREGUE · EXPIRADA · RENOVADA · INDEFERIDA · ANULADA
    observacoes      TEXT NULL,                                       -- notas do funcionário ao registar
    parecer_texto    TEXT NULL,                                       -- despacho / motivo da recusa ou anulação
    registado_por    INT NULL,
    data_pedido      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    prazo_limite     DATETIME NULL,                                   -- registo + 48 horas (prazo máximo do licenciamento)
    data_despacho    DATE NULL,                                       -- data do despacho do Director
    director_id      INT NULL,
    director_nome    VARCHAR(150) NULL,                               -- quem assina a licença
    data_disponivel  DATETIME NULL,                                   -- ficou pronta para levantar (transportador notificado)
    data_entrega     DATE NULL,                                       -- levantada pelo transportador
    entregue_a       VARCHAR(150) NULL,                               -- nome de quem levantou
    data_emissao     DATE NULL,
    validade         DATE NULL,
    numero_oficial   VARCHAR(40)  NULL,                               -- ex.: 0123/INIC./DPTC-CD/2026 (mantém-se nas prorrogações)
    dados_ocasional  TEXT NULL,                                       -- JSON: dados da credencial da licença Ocasional
    parecer_chefe    TEXT NULL,                                       -- parecer do Chefe do Departamento dos Transportes e Segurança
    parecer_por      INT NULL,                                        -- quem registou o parecer
    parecer_em       DATETIME NULL,
    despacho_texto   TEXT NULL,                                       -- despacho do Director Provincial (autoriza ou indefere)
    despacho_por     INT NULL,                                        -- funcionário que registou o despacho
    despacho_em      DATETIME NULL,
    concluido_em     DATETIME NULL,                                   -- decisão final (autorizada ou indeferida): mede o prazo de 48 horas
    notificado_em    DATETIME NULL,
    aviso_expiracao_em DATETIME NULL,
    KEY idx_licencas_estado (estado),
    KEY idx_licencas_numero (numero_oficial),
    KEY idx_licencas_transportador (transportador_id),
    FOREIGN KEY (transportador_id) REFERENCES transportadores(id) ON DELETE SET NULL,
    FOREIGN KEY (veiculo_id)       REFERENCES veiculos(id)        ON DELETE SET NULL,
    FOREIGN KEY (rota_id)          REFERENCES rotas(id)           ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. HISTÓRICO DE DECISÕES (auditoria de cada licença)
CREATE TABLE IF NOT EXISTS pareceres_tecnicos (
    id            INT AUTO_INCREMENT PRIMARY KEY,
    licenca_id    INT NOT NULL,
    tecnico_id    INT NULL,
    decisao       VARCHAR(20) NOT NULL,
    parecer_texto TEXT NULL,
    criado_em     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_parecer_licenca (licenca_id),
    FOREIGN KEY (licenca_id) REFERENCES licencas(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7-B. NOTIFICAÇÕES AOS TRANSPORTADORES (licença disponível, a expirar, expirada, anulada) — o que foi enviado, para onde e se chegou
CREATE TABLE IF NOT EXISTS notificacoes (
    id               INT AUTO_INCREMENT PRIMARY KEY,
    licenca_id       INT NULL,
    transportador_id INT NULL,
    tipo             VARCHAR(20)  NOT NULL,          -- DISPONIVEL · EXPIRA · EXPIRADA · ANULADA · RENOVADA
    canal            VARCHAR(10)  NOT NULL DEFAULT 'EMAIL',
    destino          VARCHAR(150) NULL,
    estado           VARCHAR(15)  NOT NULL,          -- ENVIADA · FALHOU · SEM_CONTACTO
    detalhe          VARCHAR(255) NULL,
    criado_por       INT NULL,
    criado_em        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_notif_licenca (licenca_id),
    KEY idx_notif_transportador (transportador_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. REGISTO DE ACTIVIDADE (quem fez o quê e quando)
CREATE TABLE IF NOT EXISTS atividades_log (
    id            INT AUTO_INCREMENT PRIMARY KEY,
    utilizador_id INT NULL,
    mensagem      TEXT NOT NULL,
    ip_origem     VARCHAR(45) NULL,
    data_hora     TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. CONTADORES DO NÚMERO OFICIAL — uma linha por tipo de licença e ano; bloqueada (FOR UPDATE) ao aprovar,
--    para que duas aprovações simultâneas nunca recebam o mesmo número.
CREATE TABLE IF NOT EXISTS contadores_licenca (
    tipo   VARCHAR(40) NOT NULL,
    ano    SMALLINT    NOT NULL,
    ultimo INT         NOT NULL DEFAULT 0,
    PRIMARY KEY (tipo, ano)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. ROTAS OFICIAIS (INE 2024) — INSERT IGNORE: pode executar-se várias vezes sem duplicar
INSERT IGNORE INTO rotas (codigo, origem, destino, distancia, tipo, requer_transporte_maritimo, observacoes_ine, estado) VALUES
('R-01', 'Pemba', 'Metuge',             42.00, 'Passageiros/Carga', 0, 'Percurso mais utilizado (INE 2024)', 'Ativa'),
('R-02', 'Pemba', 'Mecúfi',             52.00, 'Passageiros/Carga', 0, 'Percurso mais utilizado (INE 2024)', 'Ativa'),
('R-03', 'Pemba', 'Ancuabe',           108.00, 'Passageiros/Carga', 0, 'Percurso mais utilizado (INE 2024)', 'Ativa'),
('R-04', 'Pemba', 'Ibo',               117.00, 'Misto',             1, 'INE indica 117 km; requer confirmação da travessia marítima', 'Ativa'),
('R-05', 'Pemba', 'Chiúre',            151.00, 'Passageiros/Carga', 0, 'Percurso mais utilizado (INE 2024)', 'Ativa'),
('R-06', 'Pemba', 'Macomia',           202.00, 'Passageiros/Carga', 0, 'Percurso mais utilizado (INE 2024)', 'Ativa'),
('R-07', 'Pemba', 'Namuno',            202.00, 'Passageiros/Carga', 0, 'Percurso mais utilizado (INE 2024)', 'Ativa'),
('R-08', 'Pemba', 'Montepuez',         205.00, 'Passageiros/Carga', 0, 'Corredor Principal Oeste (INE 2024)', 'Ativa'),
('R-09', 'Pemba', 'Meluco',            218.00, 'Passageiros/Carga', 0, 'Percurso mais utilizado (INE 2024)', 'Ativa'),
('R-10', 'Pemba', 'Muidumbe',          275.00, 'Passageiros/Carga', 0, 'Percurso mais utilizado (INE 2024)', 'Ativa'),
('R-11', 'Pemba', 'Balama',            292.00, 'Passageiros/Carga', 0, 'Percurso mais utilizado (INE 2024)', 'Ativa'),
('R-12', 'Pemba', 'Mueda',             317.00, 'Passageiros/Carga', 0, 'Planalto Mueda (INE 2024)', 'Ativa'),
('R-13', 'Pemba', 'Mocímboa da Praia', 346.00, 'Passageiros/Carga', 0, 'Corredor Norte (INE 2024)', 'Ativa'),
('R-14', 'Pemba', 'Nangade',           387.00, 'Passageiros/Carga', 0, 'Percurso mais utilizado (INE 2024)', 'Ativa'),
('R-15', 'Pemba', 'Palma',             428.00, 'Passageiros/Carga', 0, 'Extremo Norte (INE 2024)', 'Ativa'),
('R-16', 'Pemba', 'Quissanga',            NULL, 'Misto',             1, 'Não publicado no Quadro Q.1.2.2 do INE 2024 — aguarda confirmação', 'Pendente');

-- 11. CÓPIAS DE SEGURANÇA (registo de quando foram feitas e repostas)
--     COPIA = descarregada pelo Administrador (guardada fora do computador) · AUTOMATICA = guardada no servidor · REPOSICAO = dados repostos
CREATE TABLE IF NOT EXISTS copias_seguranca (
    id            INT AUTO_INCREMENT PRIMARY KEY,
    tipo          VARCHAR(12) NOT NULL DEFAULT 'COPIA',
    registos      INT NOT NULL DEFAULT 0,
    tamanho       INT NOT NULL DEFAULT 0,
    ficheiro      VARCHAR(120) NULL,
    utilizador_id INT NULL,
    criado_em     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_copias_data (criado_em)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;