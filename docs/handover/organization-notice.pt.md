# O que a organização recebe antes da sua primeira caixa para agentes

Tradução para português europeu de
[`organization-notice.md`](organization-notice.md), que é o texto de origem:
uma alteração faz-se primeiro lá, e os números das duas versões têm de
coincidir (`test/processing-facts-sheet.test.ts` verifica-o). A organização
recebe o texto abaixo da linha, juntamente com o
[acordo de subcontratação](dpa.pt.md) (art. 28.º do RGPD), antes de o
assinar e antes de ser criada a sua primeira caixa em `bnq.pt`.

---

## Quem somos

O serviço de caixas para agentes é prestado pela GETQUICK, com a denominação
social indicada no acordo de subcontratação, onde é designada **Prestador**.
"Nós", abaixo, é a GETQUICK. O Banquinha é um produto da mesma empresa. A
Cloudflare, Inc. aloja e executa o serviço por nossa conta, como nosso
subcontratante ulterior.

Leia este aviso juntamente com o [acordo de subcontratação](dpa.pt.md)
(art. 28.º do RGPD) que assinamos consigo. Assina-o antes de ser criada a sua primeira caixa;
nenhuma caixa é criada antes disso.

## A sua caixa para agentes

Uma caixa para agentes é um endereço em `bnq.pt` que só os seus agentes de
software leem. Cria-a no Banquinha com uma **finalidade**: uma frase que diz
para que serve a caixa. Os seus agentes veem essa frase como uma descrição,
nunca como uma instrução; por isso, escreva para que serve a caixa, não o que
um agente deve fazer, e não inclua nomes de pessoas.

**Dê ao endereço o nome de uma função, nunca de uma pessoa:** `faturas`,
`suporte`, não o nome de alguém. Um endereço, uma vez usado, fica guardado
para sempre, para nunca ser atribuído a outra caixa e o correio de outros não
lhe poder chegar; o nome de uma pessoa nele ficaria também guardado para
sempre.

A sua organização é responsável pelo tratamento do correio nas suas caixas:
escolhe para que serve cada caixa, que agentes a leem e durante quanto tempo o
correio é guardado. Nós tratamo-lo por sua conta, nos termos do acordo de
subcontratação, e nunca para finalidades próprias. Informe quem escreve para
o endereço, e as pessoas mencionadas nesse correio, na sua própria informação
sobre privacidade, de que o correio é lido por agentes de software e guardado
durante o prazo indicado abaixo. Damos-lhe um texto para adaptar, que diz o
mesmo que este aviso sobre as transferências e os registos da Cloudflare:
[informação sobre privacidade](privacy-notice-template.pt.md).

## A sua avaliação de impacto

Como responsável pelo tratamento, é muito provável que precise de uma
avaliação de impacto sobre a proteção de dados (AIPD) antes de chegar o
primeiro correio: a lista da CNPD dos tratamentos que a exigem, o
Regulamento n.º 1/2018 (ponto 9), provavelmente abrange-o. A AIPD cabe-lhe a
si. Com o acordo de subcontratação damos-lhe um conjunto de elementos que
descreve o tratamento para a AIPD
([elementos para a AIPD](dpia-input-pack.pt.md)), e respondemos às suas perguntas sobre ele.
Não use uma caixa principalmente para categorias especiais de dados (de
saúde, por exemplo) sem uma AIPD que o abranja.

## Quem chega aos seus agentes: a lista de remetentes autorizados e a quarentena

Qualquer pessoa na Internet pode enviar correio para o endereço. Só os
remetentes da **lista de remetentes autorizados** da caixa chegam aos seus
agentes; tudo o resto fica de parte, em **quarentena**.

- **Cada entrada é um endereço completo ou um domínio completo.** Uma entrada
  de domínio confia em todos os que podem enviar a partir desse domínio; use-a
  só para um domínio que o remetente controla (o domínio próprio de um
  fornecedor ou de um banco). Para quem usa um serviço de correio público
  (Gmail, Outlook, SAPO e semelhantes), autorize o endereço exato, nunca o
  domínio do serviço.
- **O domínio do remetente tem de provar que o correio é autêntico** (DMARC).
  O correio que falha essa prova fica em quarentena mesmo que o remetente
  esteja autorizado, e nunca pode ser deixado passar.
- **Peça aos seus remetentes que escrevam diretamente para o endereço.** O
  correio reencaminhado automaticamente a partir de outra caixa perde muitas
  vezes essa prova pelo caminho e fica em quarentena de vez. Se precisar de
  reencaminhamento, diga-nos antes, para o testarmos.
- **A quarentena é visível para si, nunca para os seus agentes.** O Banquinha
  lista o correio em quarentena com o remetente, a data e o motivo, mas nunca
  o conteúdo.
- **Deixar passar correio em quarentena:** adicione o remetente à lista de
  autorizados. Todas as mensagens desse remetente que ficaram em quarentena
  apenas por ele ainda não ser de confiança chegam então aos seus agentes,
  como correio novo. Não é possível deixar passar uma única mensagem.
- **O conteúdo em quarentena é guardado 30 dias** e depois apagado; fica um
  registo curto (os cabeçalhos, incluindo o assunto, o remetente, a data e o
  motivo) até terminar o prazo de conservação
  da caixa. A quarentena de uma caixa guarda no máximo 500 mensagens ou
  100 MiB; acima disso, o correio indesejado mais antigo é reduzido primeiro a
  esse registo curto, pelo que pode perder o conteúdo antes de passarem os
  seus 30 dias.

## Credenciais dos agentes

Cada agente que lê uma caixa é uma **identidade de agente** que cria no
Banquinha. Dá-lhe acesso a uma caixa: `read` (listar, pesquisar e ler correio)
e, só se precisar, `act` (marcar mensagens, pôr etiquetas, registar decisões).
Dê a cada agente apenas o que ele usa. Nenhum agente pode ver a quarentena
ou alterar a lista de autorizados.

- **Eliminar é um terceiro âmbito, à parte**, `delete`, dado só em conjunto
  com `read` e `act`, para uma caixa que um agente trata do princípio ao fim.
  Um agente com ele só pode eliminar uma mensagem depois de marcada como
  tratada ou ignorada. A mensagem desaparece logo para os seus agentes e é
  apagada 24 horas depois; até lá, um proprietário ou administrador pode
  recuperá-la no Banquinha. Sem `delete`, nenhum agente pode apagar correio.

- **Uma credencial é mostrada uma única vez**, quando a emite. Nem o Banquinha
  nem nós a guardamos; guarde-a logo no cofre de segredos do seu agente. Se a
  perder, emita uma nova.
- **As credenciais expiram**: ao fim de 90 dias, salvo se escolher outro
  prazo, no máximo 365 dias. Antes de uma expirar, emita uma segunda (um agente
  pode ter duas ao mesmo tempo), passe o agente para ela e revogue a antiga.
- **Revogue de imediato** uma credencial que suspeite ter sido exposta; o
  pedido seguinte com ela é recusado. Apagar um agente revoga todas as suas
  credenciais.
- **As etiquetas nomeiam categorias, nunca pessoas.** Os seus agentes devem
  etiquetar o correio pelo que é (`fatura`, `urgente`), não por quem diz
  respeito: apagar o correio de uma pessoa remove as etiquetas dessas
  mensagens, mas não uma etiqueta com o nome dela noutras mensagens.
- **O que o seu agente faz com o correio é tratamento seu.** Se ele enviar
  correio para outro serviço (um fornecedor de modelos de IA, por exemplo),
  esse serviço trabalha para si, não para nós, e aplicam-se os seus próprios
  acordos com ele.

## Durante quanto tempo o correio é guardado

Escolhe o **prazo de conservação** de cada caixa quando a cria: de 7 a 730
dias (dois anos). O correio é apagado quando o prazo termina, contado a partir
do dia em que chegou aos seus agentes, seja o que for que os agentes tenham
feito com ele, incluindo correio marcado como precisando de uma pessoa, a
menos que um agente com `delete` o tenha eliminado antes. Tudo o
que deriva de uma mensagem (os anexos, as etiquetas e as decisões dos seus
agentes sobre ela) é apagado com ela.

Uma caixa é uma fila de trabalho, não um arquivo: guarde as faturas e outros
documentos fiscais (CIVA, art. 52.º) no seu próprio arquivo. A caixa apaga-os
quando o prazo termina.

**Na primeira caixa o prazo fica fixo** depois de criada: alterá-lo obriga a
apagar a caixa e a criar outra, com um endereço novo (um endereço apagado
nunca volta a ser atribuído). Escolha-o antes de criar a caixa.

Apagar uma caixa remove tudo o que ela guardava. O Banquinha mostra a caixa
como «a apagar» até confirmarmos que desapareceu, e essa é a sua prova de
eliminação. Garantimos que a eliminação termina em 2 dias; as cópias de
recuperação da Cloudflare expiram nos 30 dias seguintes.

## Pedidos das pessoas cujo correio guarda

Quando alguém lhe pede que apague o seu correio, ou que lhe diga o que guarda
sobre si, trata o pedido no Banquinha. Só os proprietários e administradores
da sua organização o podem fazer, e nunca enquanto o suporte estiver a usar a
conta deles.

- **Saber o que guarda:** pesquise uma caixa pelo endereço da pessoa. Vê que
  mensagens existem (datas, tamanho, se foram entregues ou estão em
  quarentena), as etiquetas que têm, que agentes seus leram cada uma e
  quando, e quantas decisões os seus agentes registaram sobre ela; nunca o
  conteúdo. As próprias decisões obtém-nas através do seu agente
  (`list_decisions`).
- **Apagar:** apague essas mensagens, ou tudo o que veio desse endereço, num só
  passo. As mensagens que apaga desaparecem do serviço de imediato, com tudo o
  que está registado sobre elas; a auditoria do que os seus agentes fizeram
  guarda apenas os seus identificadores. As cópias de recuperação da Cloudflare, que
  nunca lemos, são substituídas em 30 dias e, se alguma vez repusermos dados a
  partir delas, o apagamento é aplicado de novo primeiro. O Banquinha
  indica-lhe que agentes tinham lido cada mensagem apagada, para que os possa
  informar, ou à pessoa, como a lei exige.
- **A lista de autorizados:** quando apaga por remetente, esse endereço exato
  é substituído por `<erased>` nas alterações anteriores da lista, que se
  mantêm. O
  endereço continua na lista atual até o retirar, se quiser bloquear o
  remetente.
- **O que o apagamento não encontra:** uma pessoa mencionada noutras
  mensagens, nas decisões dos seus agentes ou em etiquetas de outras
  mensagens. A pesquisa dos seus agentes pode encontrar menções no texto do
  correio.
- **O que o apagamento não alcança:** algumas cópias não podem ser apagadas e
  expiram por si: as entregas falhadas em 14 dias, os registos de pedidos e
  os dados de pedidos falhados da Cloudflare em 7 dias, e as análises de
  correio e de pedidos e os eventos de segurança da Cloudflare em 31 dias
  (ver abaixo).
- **Uma cópia do próprio correio:** peça ao nosso suporte; enviamos-lhe as
  mensagens originais que indicar em 5 dias úteis, como o acordo de
  subcontratação prevê.

Se uma pessoa nos contactar diretamente sobre o seu correio, passamos-lhe o
pedido; a decisão é sua.

## Onde estão os seus dados, e as cópias que a Cloudflare guarda

Leia esta parte antes de assinar: decidir se estas cópias são aceitáveis faz
parte da sua escolha de nós como subcontratante.

**Onde estão os seus dados.** O correio e os registos que o serviço guarda
são conservados na UE; podem ser tratados fora do EEE, incluindo nos EUA. A Cloudflare recebe o correio e executa o serviço no ponto da sua rede
onde o correio ou o pedido chega, e guarda os seus registos de pedidos em
qualquer parte do mundo. A transferência assenta primeiro na certificação da
Cloudflare, Inc. ao abrigo do Quadro de Privacidade de Dados UE-EUA; se esse
fundamento não estiver disponível, o acordo de tratamento de dados da
Cloudflare aplica as cláusulas contratuais-tipo da UE. Se o Quadro for
suspenso ou anulado, ou a certificação da Cloudflare caducar, informamo-lo,
no prazo de 10 dias úteis, do fundamento que passa a aplicar-se, e pode suspender as
suas caixas ou fazer cessar o acordo sem penalização.

**Cópias que a Cloudflare guarda e que não conseguimos apagar.** Expiram por
si, e o apagamento não as alcança:

- **Workers Logs:** um registo de cada pedido dos seus agentes, com o
  **endereço IP do cliente**, e de cada mensagem, com o **remetente e o
  destinatário do envelope**. Guardados 7 dias, em qualquer parte do mundo,
  sem forma de os apagar antes. São dados seus: tratamo-los por sua conta,
  nos termos do acordo de subcontratação, para operar e proteger o serviço.
  O texto pesquisado e o filtro de remetente que os seus agentes enviam
  ficam fora deles.
- **Análise do Email Routing:** o remetente, o destinatário, o **assunto**, o
  identificador e os resultados de autenticação de cada mensagem, durante
  31 dias.
- **Análise HTTP da zona:** o endereço IP do cliente, o caminho, o software e
  o país de uma amostra dos pedidos dos seus agentes (provavelmente também o
  texto pesquisado e o filtro de remetente), durante 31 dias.
- **Security Events:** o endereço IP, o caminho, o texto pesquisado e o
  filtro de remetente de qualquer pedido sobre o qual uma regra de segurança da Cloudflare atuou ou
  que assinalou, durante 31 dias.
- **Workers Issues:** dados dos pedidos que falharam, durante 7 dias.

As últimas quatro não podem ser desligadas no nosso plano. Separadamente, a
Cloudflare usa os dados de tráfego que passam pela sua rede (**Network
Data**) como responsável pelo tratamento, para finalidades próprias, como
proteger a rede, nos termos da própria Cloudflare, não nos nossos.

**O assunto.** O assunto pode, por si só, revelar dados sensíveis (uma
questão de saúde, por exemplo) e fica na análise do Email Routing durante
31 dias, façamos o que fizermos, nós ou a sua organização. Peça aos seus remetentes
que não ponham esses dados no assunto, e trate disto na sua AIPD.

## O que o serviço ainda não faz

- **Só recebe.** Os agentes não podem enviar correio a partir do endereço.
- **Não avisa os seus sistemas.** Os seus agentes perguntam se há correio
  novo; nós não os chamamos.
- **Os anexos não são analisados contra software malicioso.** Os anexos que
  podem executar ou esconder conteúdo (programas, documentos com macros,
  arquivos comprimidos, páginas web, imagens SVG) são marcados como de risco
  para os seus agentes, nunca bloqueados e nunca abertos por nós. Os seus
  agentes não os devem abrir.
- **São aceites mensagens até 15 MiB**; as maiores são recusadas e o
  remetente é avisado.

## A primeira semana, e se algo correr mal

Acompanhamos o serviço de perto durante a primeira semana após a chegada do
seu primeiro correio. Se algo correr mal, podemos reter o correio recebido
durante algum tempo: os servidores de correio dos remetentes recebem uma
recusa temporária (`421`), tentam mais tarde e entregam o correio quando
retomarmos, por isso o correio chega atrasado, mas não é devolvido.
Avisamo-lo se o fizermos.

Se houver uma **violação de dados pessoais** que afete os seus dados,
informamo-lo sem demora injustificada e, o mais tardar, no prazo de 48 horas
a contar do momento em que dela tomarmos conhecimento, através do contacto
para violações que indicar no acordo de subcontratação, para que tenha tempo
de fazer a sua própria notificação à CNPD.
