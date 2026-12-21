// ligacao.js — dados da ligação ao MySQL, usados por db.js e criarBase.js (lidos do .env ou das variáveis do alojamento)
require('../env');
const fs = require('fs');

const anfitriao = process.env.DB_HOST || 'localhost';
const local = ['localhost', '127.0.0.1', '::1'].includes(anfitriao);

const ligacao = {
    host: anfitriao,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    // MySQL 8 no mesmo computador: autoriza a troca da chave no início de sessão (a ligação não sai da máquina)
    allowPublicKeyRetrieval: local
};
// Base de dados na nuvem (ex.: TiDB Cloud): DB_SSL=true cifra a ligação e confirma o certificado do servidor
if (process.env.DB_SSL === 'true') {
    ligacao.ssl = { minVersion: 'TLSv1.2', rejectUnauthorized: true };
    if (process.env.DB_SSL_CA) ligacao.ssl.ca = fs.readFileSync(process.env.DB_SSL_CA);
}
module.exports = ligacao;