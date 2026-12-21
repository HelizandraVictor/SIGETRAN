// Arranca o servidor REAL com uma base de dados SQLite em memória (para testes manuais/E2E). Não precisa de MySQL.
// Uso: node tests/serve.js   (pessoal de teste: func@dptc.test / director@dptc.test — palavra-passe Func#2026test)
const path = require('path');
const { instalar } = require('./sqliteDb');
// Com TESTE_MYSQL=1 usa o MySQL verdadeiro indicado em DB_HOST/DB_USER/DB_PASSWORD/DB_NAME.
// ATENÇÃO: use uma base de dados só para testes (ex.: sigetran_teste), nunca a da DPTC.
if (process.env.TESTE_MYSQL && !/teste/i.test(process.env.DB_NAME || '')) { console.error('Por segurança, DB_NAME tem de conter "teste".'); process.exit(1); }
if (!process.env.TESTE_MYSQL) instalar();
require('../Backend/services/emailService')._definirTransporter({ sendMail: async (o) => { console.log('EMAIL SIMULADO ->', o.to, '|', o.subject); global.__ultimoEmail = o; try { require('fs').appendFileSync(process.env.E2E_MAIL_LOG || '/dev/null', JSON.stringify({ to: o.to, subject: o.subject, text: o.text }) + '\n'); } catch (_) {} return {}; } });
process.env.LIMITE_DESLIGADO = '1';
process.env.PORT = process.env.PORT || '3000';
process.env.JWT_SECRET = process.env.JWT_SECRET || require('crypto').randomBytes(40).toString('hex');
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'AdminTeste#2026';
// o .env real (se existir) é carregado por Backend/env.js, mas não substitui variáveis já definidas
const app = require(path.join(__dirname, '..', 'Backend', 'server.js'));
const db = require(path.join(__dirname, '..', 'Backend', 'config', 'db'));
const { migrar } = require(path.join(__dirname, '..', 'Backend', 'migrations'));
const { criarAdminSeNaoExistir } = require(path.join(__dirname, '..', 'Backend', 'routes', 'authRoutes'));
(async () => {
    await migrar(db); await criarAdminSeNaoExistir(db);
    const bcrypt = require('bcryptjs'); const h = await bcrypt.hash('Func#2026test', 10);
    for (const [nome, email, perfil] of [['Ana Funcionária', 'func@dptc.test', 'LICENCIAMENTO'], ['Nelson Victor Pereira', 'director@dptc.test', 'DIRECTOR']]) {
        await db.execute("INSERT IGNORE INTO utilizadores (nome, username, email, password, perfil, estado) VALUES (?, ?, ?, ?, ?, 'ATIVO')", [nome, email, email, h, perfil]);
    }
    app.server.listen(process.env.PORT, () => console.log('SERVIDOR DE TESTE PRONTO'));
})();