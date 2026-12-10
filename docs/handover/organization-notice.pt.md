# O que a organização recebe antes da sua primeira caixa para agentes

Tradução para português europeu de
[`organization-notice.md`](organization-notice.md), que é o texto de origem:
uma alteração faz-se primeiro lá. A organização recebe o texto abaixo da linha,
juntamente com o [acordo de subcontratação](dpa.pt.md) (art. 28.º do RGPD), antes de ser
criada a sua primeira caixa em `bnq.pt`.

---

## A sua caixa para agentes

Uma caixa para agentes é um endereço em `bnq.pt` que só os seus agentes de
software leem. Cria-a no Banquinha com uma **finalidade**: uma frase que diz
para que serve a caixa. Os seus agentes veem essa frase como uma descrição,
nunca como uma instrução; por isso, escreva para que serve a caixa, não o que
um agente deve fazer, e não inclua nomes de pessoas.

A sua organização é responsável pelo tratamento do correio nas suas caixas:
escolhe para que serve cada caixa, que agentes a leem e durante quanto tempo o
correio é guardado. Nós tratamo-lo por sua conta, nos termos do acordo de
subcontratação. Informe quem escreve para o endereço, na sua própria
informação sobre privacidade, de que o correio é lido por agentes de software
e guardado durante o prazo indicado abaixo.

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
  registo curto (remetente, data, motivo) até terminar o prazo de conservação
  da caixa. A quarentena de uma caixa guarda no máximo 500 mensagens ou
  100 MiB; acima disso, o correio indesejado mais antigo é reduzido primeiro a
  esse registo curto.

## Credenciais dos agentes

Cada agente que lê uma caixa é uma **identidade de agente** que cria no
Banquinha. Dá-lhe acesso a uma caixa: `read` (listar, pesquisar e ler correio)
e, só se precisar, `act` (marcar mensagens, pôr etiquetas, registar decisões).
Dê a cada agente apenas o que ele usa. Nenhum agente pode ver a quarentena,
alterar a lista de autorizados ou apagar correio.

- **Uma credencial é mostrada uma única vez**, quando a emite. Nem o Banquinha
  nem nós a guardamos; guarde-a logo no cofre de segredos do seu agente. Se a
  perder, emita uma nova.
- **As credenciais expiram**: ao fim de 90 dias, salvo se escolher outro
  prazo, no máximo 365 dias. Antes de uma expirar, emita uma segunda (um agente
  pode ter duas ao mesmo tempo), passe o agente para ela e revogue a antiga.
- **Revogue de imediato** uma credencial que suspeite ter sido exposta; o
  pedido seguinte com ela é recusado. Apagar um agente revoga todas as suas
  credenciais.
- **O que o seu agente faz com o correio é tratamento seu.** Se ele enviar
  correio para outro serviço (um fornecedor de modelos de IA, por exemplo),
  esse serviço trabalha para si, não para nós, e aplicam-se os seus próprios
  acordos com ele.

## Durante quanto tempo o correio é guardado

Escolhe o **prazo de conservação** de cada caixa quando a cria: de 7 a 730
dias (dois anos). O correio é apagado quando o prazo termina, contado a partir
do dia em que chegou aos seus agentes, seja o que for que os agentes tenham
feito com ele, incluindo correio marcado como precisando de uma pessoa. Tudo o
que deriva de uma mensagem (os anexos, as etiquetas e as decisões dos seus
agentes sobre ela) é apagado com ela.

**Na primeira caixa o prazo fica fixo** depois de criada: alterá-lo obriga a
apagar a caixa e a criar outra, com um endereço novo (um endereço apagado
nunca volta a ser atribuído). Escolha-o antes de criar a caixa.

Apagar uma caixa remove tudo o que ela guardava. O Banquinha mostra a caixa
como «a apagar» até confirmarmos que desapareceu, e essa é a sua prova de
eliminação. Garantimos que a eliminação termina em 2 dias; as nossas cópias
de segurança expiram nos 30 dias seguintes.

## Pedidos das pessoas cujo correio guarda

Quando alguém lhe pede que apague o seu correio, ou que lhe diga o que guarda
sobre si, trata o pedido no Banquinha. Só os proprietários e administradores
da sua organização o podem fazer, e nunca enquanto o suporte estiver a usar a
conta deles.

- **Saber o que guarda:** pesquise uma caixa pelo endereço da pessoa. Vê que
  mensagens existem (datas, tamanho, se foram entregues ou estão em
  quarentena), nunca o seu conteúdo.
- **Apagar:** apague essas mensagens, ou tudo o que veio desse endereço, num só
  passo. Desaparecem do serviço de imediato e das nossas cópias de segurança
  em 30 dias. O Banquinha indica-lhe que agentes tinham lido cada mensagem
  apagada, para que os possa informar, ou à pessoa, como a lei exige.
- **O que a eliminação não alcança:** menções à pessoa dentro de outras
  mensagens, ou nas decisões dos seus agentes sobre outras mensagens; o
  endereço dela na lista de autorizados (retire-o você, se a quiser
  bloquear; um apagamento por remetente substitui-o no histórico de
  alterações da lista); e os registos do
  serviço e do encaminhamento de correio, que guardam os endereços de
  remetente e destinatário (os do encaminhamento também o assunto) e expiram
  por si em 31 dias.
- **Uma cópia do próprio correio:** peça ao nosso suporte; enviamos-lhe as
  mensagens originais que indicar.

Se uma pessoa nos contactar diretamente sobre o seu correio, passamos-lhe o
pedido; a decisão é sua.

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

## A primeira semana

Acompanhamos o serviço de perto durante a primeira semana após a chegada do
seu primeiro correio. Se algo correr mal, podemos reter o correio recebido
durante algum tempo: os servidores de correio dos remetentes são instruídos a
tentar mais tarde e entregam-no quando retomarmos, por isso o correio chega
atrasado, mas não é devolvido. Avisamo-lo se o fizermos. Se houver um
incidente de segurança que afete os seus dados, informamo-lo em 48 horas.
