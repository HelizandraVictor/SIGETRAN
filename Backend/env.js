// env.js — carrega o .env SEMPRE a partir da pasta Backend (independente de onde o node é executado)
// e valida os segredos obrigatórios. Se o JWT_SECRET for fraco ou estiver em falta, o servidor não arranca.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const SEGREDOS_PROIBIDOS = ['chave_secreta_sigetran', 'secret', 'changeme', 'jwt_secret', 'sigetran_chave_secreta_cabo_delgado_2026'];

function obterJwtSecret() {
    const segredo = process.env.JWT_SECRET;
    if (!segredo || segredo.length < 32 || SEGREDOS_PROIBIDOS.includes(segredo)) {
        console.error('[ERRO FATAL] JWT_SECRET em falta ou fraco (mínimo 32 caracteres).');
        console.error('Gere um com:  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"');
        console.error('e coloque-o em Backend/.env  (JWT_SECRET=...)');
        process.exit(1);
    }
    return segredo;
}

module.exports = { obterJwtSecret };
