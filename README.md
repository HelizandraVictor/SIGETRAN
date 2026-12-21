# SIGETRAN 2.2

Sistema de Emissão de Licenças e Gestão de Rotas de Transporte, de uso interno da DPTC de Cabo Delgado.

## O que é preciso
- Node.js 20 ou superior
- MySQL 8

## Instalar
1. Abra a pasta do projecto no terminal e execute `npm install`.
2. Copie `Backend/.env.example` para `Backend/.env` e preencha as configurações necessárias.
3. No MySQL, crie o utilizador indicado em `DB_USER`, com permissões sobre a base de dados `sigetran_db`.
4. Execute `npm start`.
5. Abra `http://localhost:3000` (ou a porta indicada em `PORT`).

Se a base de dados já existir de uma versão anterior, o sistema actualiza-a no arranque. Faça antes uma cópia de segurança.

## Comandos

| Comando | Para que serve |
|---|---|
| `npm start` | Arrancar o sistema |
| `npm test` | Executar os testes |
| `npm run admin:reset` | Repor a palavra-passe do Administrador |
| `npm run staff:criar` | Criar uma conta do pessoal pelo terminal |

## Segurança

Nunca partilhar:
- `Backend/.env`
- `Backend/uploads`
- `Backend/backups`

Estas pastas podem conter palavras-passe e dados privados.