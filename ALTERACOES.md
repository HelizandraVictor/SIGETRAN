# Alterações da versão 2.2 (telemóvel)

- Página de entrada mais pequena no telemóvel: cabe inteira no ecrã, sem deslizar. No computador ficou igual.
- Janelas (fichas, licenças, formulários, confirmações) e menus já não saem do ecrã.
- O botão «voltar» do telemóvel fecha primeiro a janela ou o menu aberto; depois regressa à secção anterior. Já não volta à página de entrada.
- Os ficheiros da interface têm número de versão, para o telemóvel não usar uma cópia antiga guardada.

# Alterações da versão 2.1

## Erros corrigidos
- Os testes não arrancavam, por causa do nome estragado de um ficheiro (`tests/sqliteDb.js`).
- O ecrã das cópias de segurança não funcionava: o módulo não estava ligado ao servidor. A cópia automática diária também passou a ser feita.
- Dois registos de licença ao mesmo tempo podiam bloquear-se e um falhava. A operação é agora repetida sozinha.
- As prorrogações impressas podiam misturar licenças de tipos diferentes com o mesmo número.
- O número de licença repetido é agora verificado dentro de cada tipo.
- A palavra-passe do MySQL estava escrita em `config/db.js`, e o `.env.example` tinha credenciais reais. Foram retiradas.
- Cabeçalhos dos PDF e dos e-mails uniformizados.
- Numa instalação nova, a base de dados é agora criada no primeiro arranque.

## Desempenho
- Lista de viaturas com 2.000 registos: de 1.341 ms para 18 ms.
- Letra da interface guardada no próprio sistema: funciona sem Internet.
- Imagem de entrada mais leve no telemóvel.

## Usabilidade e ecrãs pequenos
- Atalhos no painel para as tarefas mais comuns.
- Alerta das licenças em preparação há mais de 48 horas.
- Corrigida a barra superior, que ultrapassava a largura do telemóvel.
- Cartões do painel sem valores cortados e botões maiores para o toque.
- Verificado em 11 tamanhos de ecrã, de 320 a 1920 píxeis.
