// config/db.js — pool de ligações MySQL (dados da ligação em ligacao.js)
const mysql = require('mysql2/promise');
const ligacao = require('./ligacao');

const pool = mysql.createPool({
    ...ligacao,
    database: process.env.DB_NAME || 'sigetran_db',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    enableKeepAlive: true,
    dateStrings: ['DATE'] // DATE chega como 'AAAA-MM-DD' (sem deslocação de fuso horário)
});

// Na nuvem a base de dados está em UTC: DB_FUSO=+02:00 põe-na na hora de Moçambique (usar com TZ=Africa/Maputo)
const fuso = process.env.DB_FUSO || '';
if (/^[+-]\d{2}:\d{2}$/.test(fuso)) {
    pool.on('connection', (c) => c.query(`SET time_zone = '${fuso}'`));
}

module.exports = pool;