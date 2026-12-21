# SIGETRAN 2.2

Sistema de Emissão de Licenças e Gestão de Rotas de Transporte, de uso interno da DPTC de Cabo Delgado.

## O que é preciso
- Node.js 20 ou superior
- MySQL 8

## Instalar
1. Abra a pasta do projecto no terminal e execute `npm install`.
2. Copie `Backend/.env.example` para `Backend/.env` e preencha a palavra-passe do MySQL, o `JWT_SECRET`, o `ADMIN_PASSWORD` (mínimo 10 caracteres) e o correio electrónico.
3. No MySQL, crie o utilizador indicado em `DB_USER`, com permissões sobre a base de dados `sigetran_db`.
4. Execute `npm start`. A base de dados e as tabelas são criadas sozinhas.
5. Abra `http://localhost:3000` (ou a porta indicada em `PORT`).

Se a base de dados já existir de uma versão anterior, o sistema actualiza-a no arranque. Faça antes uma cópia de segurança.

## Comandos
| Comando | Para que serve |
|---|---|
| `npm start` | Arrancar o sistema |
| `npm test` | Correr os 116 testes (base de dados em memória, não toca nos dados reais) |
| `npm run admin:reset` | Repor a palavra-passe do Administrador |
| `npm run staff:criar` | Criar uma conta do pessoal pelo terminal |

Para correr os testes num MySQL real, defina `TESTE_MYSQL=1` e um `DB_NAME` que contenha a palavra `teste`.

## Nunca partilhar
O ficheiro `Backend/.env`, as pastas `Backend/uploads` e `Backend/backups`. Contêm palavras-passe e dados reais.
