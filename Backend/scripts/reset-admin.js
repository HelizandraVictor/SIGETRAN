// Uso:  ADMIN_PASSWORD="NovaPasswordForte123" npm run admin:reset
// Redefine a palavra-passe do administrador (a conta NÃO é mexida no arranque do servidor).
const bcrypt = require('bcryptjs');
const db = require('../config/db');

(async () => {
    const email = (process.env.ADMIN_EMAIL || 'admin@sigetran.gov.mz').toLowerCase();
    const password = process.env.ADMIN_PASSWORD || process.argv[2];

    if (!password || password.length < 10) {
        console.error('Defina ADMIN_PASSWORD (mínimo 10 caracteres). Ex.: ADMIN_PASSWORD="..." npm run admin:reset');
        process.exit(1);
    }

    try {
        const hash = await bcrypt.hash(password, 12);
        const [r] = await db.execute("UPDATE utilizadores SET password = ?, perfil = 'ADMIN' WHERE LOWER(email) = ?", [hash, email]);
        console.log(r.affectedRows ? `[SUCESSO] Palavra-passe de ${email} redefinida.` : `[AVISO] Nenhum utilizador com o e-mail ${email}. Arranque o servidor para criar o admin.`);
    } catch (e) {
        console.error('[ERRO]', e.message);
        process.exitCode = 1;
    } finally {
        await db.end();
    }
})();
