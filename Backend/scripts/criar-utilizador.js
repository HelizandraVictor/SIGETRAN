// Cria uma conta de pessoal. Uso: node Backend/scripts/criar-utilizador.js "Nome" email@x.com PERFIL "palavra-passe"
// PERFIL: LICENCIAMENTO | DIRECTOR | ADMIN
const bcrypt = require('bcryptjs');
const db = require('../config/db');
(async () => {
    const [nome, email, perfil, pass] = process.argv.slice(2);
    if (!nome || !email || !['LICENCIAMENTO', 'DIRECTOR', 'ADMIN'].includes(perfil) || !pass || pass.length < 8) {
        console.error('Uso: node Backend/scripts/criar-utilizador.js "Nome" email PERFIL(LICENCIAMENTO|DIRECTOR|ADMIN) "palavra-passe (8+)"');
        process.exit(1);
    }
    const hash = await bcrypt.hash(pass, 12);
    await db.execute("INSERT INTO utilizadores (nome, email, username, password, perfil, estado) VALUES (?, ?, ?, ?, ?, 'ATIVO')", [nome, email.toLowerCase(), email.toLowerCase(), hash, perfil]);
    console.log('Conta criada:', email, perfil);
    process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });