// criarBase.js — cria a base de dados se ainda não existir (primeira instalação). Nunca apaga nada.
require('./env');
const mysql = require('mysql2/promise');

module.exports = async function criarBase() {
    const nome = process.env.DB_NAME || 'sigetran_db';
    if (!/^\w+$/.test(nome)) return;
    let conn;
    try {
        conn = await mysql.createConnection(require('./config/ligacao'));
        const [r] = await conn.query('SHOW DATABASES LIKE ?', [nome]);
        if (!r.length) {
            await conn.query(`CREATE DATABASE \`${nome}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
            console.log(`[INFO] Base de dados ${nome} criada.`);
        }
    } catch (e) {
        // alojamentos que exigem SSL ou não deixam listar bases: segue-se com a base que já existe
        console.warn('[AVISO] Não foi possível verificar ou criar a base de dados:', e.message);
    } finally { if (conn) await conn.end(); }
};