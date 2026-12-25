# Elementos para a AIPD: caixas para agentes em bnq.pt

Tradução para português europeu de
[`dpia-input-pack.md`](dpia-input-pack.md), que é o texto de origem: uma
alteração faz-se primeiro lá, e os números e as secções das duas versões têm
de coincidir (`test/dpia-input-pack.test.ts` verifica-o). São os factos de
que a organização precisa para a sua própria avaliação de impacto sobre a
proteção de dados (AIPD) das caixas para agentes que o Prestador trata por
sua conta. A organização recebe-o com o
[aviso à organização](organization-notice.pt.md) e o
[acordo de subcontratação](dpa.pt.md), cujo anexo III o promete. Os seus
factos são os da
[ficha de factos do tratamento](../data-protection/processing-facts-sheet.md),
dos anexos II e III do acordo, do aviso à organização e dos ADR 0005 e 0007.
Não é aconselhamento jurídico; um advogado revê-o depois do lançamento.

---

## Sobre este conjunto

**A AIPD é sua.** Como responsável pelo tratamento do correio das suas
caixas, decide se é necessária uma AIPD e realiza-a. Achamos muito provável
que seja: a lista da CNPD dos tratamentos que a exigem, o Regulamento
n.º 1/2018 (ponto 9) (publicado como Regulamento n.º 798/2018, Diário da
República, 2.ª série, 2018-11-30), inclui o tratamento de dados previstos no
artigo 9.º, n.º 1, ou no artigo 10.º do RGPD, ou de dados de natureza
altamente pessoal, com utilização de novas tecnologias ou nova utilização de
tecnologias já existentes. O correio pode conter qualquer tipo de dados, a
correspondência é de natureza altamente pessoal, e agentes de software a
lê-la são uma nova utilização de tecnologia. Verifique também o ponto 3 da
mesma lista: dados de categorias especiais ou de natureza altamente pessoal
recolhidos indiretamente, quando não seja possível ou exequível informar as
pessoas em causa nos termos do artigo 14.º do RGPD (artigo 14.º, n.º 5,
alínea b)), o que pode acontecer com as pessoas mencionadas no correio que
outros lhe enviam.

**Este conjunto não é uma AIPD.** São elementos para a sua: uma descrição do
tratamento que a GETQUICK (o Prestador, a sua subcontratante) realiza por sua
conta na Cloudflare, tal como está construído. Não avalia se o tratamento é
necessário e proporcional à sua finalidade, nem os riscos para as pessoas em
causa; esses juízos são seus. Também não pode descrever o que só a
organização sabe:

- a finalidade de cada caixa, e o seu fundamento de licitude;
- o que os seus agentes fazem com o correio, e se alguma decisão sobre uma
  pessoa é tomada só por um agente (artigo 22.º do RGPD);
- os serviços a que os seus agentes passam o correio, como o fornecedor do
  modelo de IA que usam, que são subcontratantes seus ou responsáveis pelo
  tratamento por direito próprio, nunca subcontratantes nossos;
- o prazo de conservação que escolhe para cada caixa;
- quem, do seu lado, pode criar agentes, alterar a lista de remetentes
  autorizados e tratar os pedidos das pessoas em causa;
- como informa os remetentes e as pessoas mencionadas no correio (damos-lhe
  [um texto para adaptar](privacy-notice-template.pt.md));
- a opinião do seu encarregado da proteção de dados, se o tiver, e das
  pessoas em causa ou dos seus representantes (artigo 35.º, n.os 2 e 9).

Respondemos às suas perguntas sobre o tratamento (anexo III do acordo de
subcontratação). Os factos abaixo são os do serviço tal como está construído
na data em que recebe este conjunto; peça-nos a versão atual quando rever a
sua AIPD.

## O que é o tratamento

O correio enviado para um endereço em `bnq.pt` que cria através da
Banquinha é recebido pelo Email Routing da Cloudflare e entregue ao serviço.
O serviço verifica a autenticação do correio e a política de remetentes da
caixa, guarda-o e dá-o aos agentes de software que cria e a quem dá acesso,
através de uma API que chamam por HTTPS. O correio de remetentes que não
estão na lista de remetentes autorizados da caixa fica à parte, em
quarentena, e nunca é mostrado aos agentes. Os agentes leem, pesquisam,
etiquetam e registam decisões sobre as mensagens. Não podem enviar correio:
o serviço só recebe. Só eliminam correio numa caixa em que deu a um agente
o âmbito `delete`, e só uma mensagem marcada como tratada ou ignorada; é
apagada 24 horas depois, e pode recuperá-la até lá. O correio é
apagado quando termina o prazo de conservação da caixa, quando a
organização o apaga, quando um desses agentes o elimina, ou quando a caixa
é eliminada.

## Titulares dos dados

- **Os remetentes** de correio para o endereço de uma caixa, e **qualquer
  pessoa mencionada** nos cabeçalhos, no corpo ou nos anexos de uma
  mensagem. Incluem pessoas que nunca escolheram este serviço e podem não
  saber que um agente lê o seu correio.
- **Os seus utilizadores da Banquinha**, cujo identificador, função e
  indicação de personificação ficam registados quando chamam os métodos de
  aprovisionamento (criar ou alterar caixas, agentes, credenciais e acessos,
  encontrar e apagar correio) ou alteram a política de remetentes de uma
  caixa.
- **As pessoas cujo nome escreve** em campos que controla: a finalidade de
  uma caixa, a parte local de um endereço, o nome ou a descrição de um
  agente, a etiqueta de uma credencial.

## Os dados

Tudo o que o serviço guarda é conservado na jurisdição da UE.

| Onde | O quê, como dados pessoais |
| --- | --- |
| Correio em bruto (Cloudflare R2) | A mensagem inteira tal como recebida, os seus anexos descodificados, e o remetente e o destinatário do envelope. |
| O registo de cada mensagem (o armazenamento próprio da caixa) | Remetente e destinatário do envelope; os cabeçalhos `From`, `To`, `Cc`, `Reply-To`, `Subject`, `Date`, `Message-ID`, `In-Reply-To`, `References` e `List-Id`; o endereço do autor; o texto do corpo; o resultado da autenticação, que contém o **endereço IP do servidor de envio**; um índice de pesquisa de texto integral sobre o assunto, o corpo, o autor e os nomes dos anexos. |
| Correio em quarentena | O mesmo. Depois do seu prazo de quarentena passa a **registo mínimo**: o corpo, os anexos e o correio em bruto são apagados; ficam os cabeçalhos, os endereços, o veredicto e o IP de envio. |
| O trabalho dos seus agentes | Etiquetas (nomes que os agentes escolhem), decisões (resumos e dados que os agentes escrevem, que podem citar o correio), estados das mensagens, e que agente leu o corpo ou o anexo de que mensagem, a primeira e a última vez. |
| Registos da caixa | A auditoria das ações dos agentes (hora, agente, operação, identificador da mensagem, resultado, nomes de etiquetas, identificadores de decisões); contadores diários de leituras; a lista de remetentes autorizados (endereços ou domínios) e o seu histórico de alterações com o utilizador que as fez; respostas guardadas para ações repetidas. |
| Registos do serviço (Cloudflare D1) | Caixas (finalidade, prazo de conservação); partes locais dos endereços, guardadas como marcas de exclusão; agentes (nome, descrição); credenciais (identificador da chave, um hash do token, etiqueta, última utilização); acessos concedidos; a auditoria das instruções dos seus utilizadores; entregas falhadas a aguardar reparação, que contêm o remetente e o destinatário do envelope; o registo de apagamentos (só identificadores). |
| Registos e análises da Cloudflare | Ver [As cópias da própria Cloudflare](#as-cópias-da-própria-cloudflare) abaixo. |

Os eventos de registo do próprio serviço contêm apenas identificadores,
contagens e motivos: nenhum endereço, endereço IP de cliente, assunto, corpo,
texto pesquisado ou token. A Banquinha nunca vê o conteúdo do correio
entregue, exceto nas caixas atendidas, onde os proprietários e administradores
da própria organização o leem e respondem; as suas ferramentas para os pedidos das pessoas em causa devolvem
apenas metadados. A GETQUICK nunca usa o conteúdo do correio para
finalidades próprias: nenhuma análise, nenhum treino, nenhum sinal entre
organizações, e nenhum modelo de IA que leia correio.

### Categorias especiais, e o assunto

**O correio pode conter qualquer tipo de dados**, incluindo categorias
especiais (artigo 9.º do RGPD: saúde, por exemplo) e dados relativos a
condenações penais e infrações (artigo 10.º), por escolha do remetente. O
serviço não procura esses dados nem os trata de forma diferente. Não use uma
caixa principalmente para categorias especiais de dados sem uma AIPD que o
abranja.

**Alerta: o assunto na análise do Email Routing.** A análise do Email
Routing da Cloudflare guarda, durante 31 dias, um evento por mensagem com o
remetente, o destinatário, o **assunto**, o identificador da mensagem e os
resultados da autenticação. O assunto pode, por si só, ser um dado de
categorias especiais (artigo 9.º do RGPD), ou um dado relativo a infrações
(artigo 10.º): «Resultado da sua análise ao VIH», «Baixa médica de março».
Estes eventos não podem ser desativados, encurtados nem apagados, nem por si
nem por nós, e um apagamento não os alcança. Trate disto na sua AIPD: por
exemplo, peça aos seus remetentes que não ponham esses dados no assunto, e
pondere-o quando escolhe a finalidade de uma caixa.

## Como circulam os dados

1. **Do servidor de correio do remetente para a Cloudflare.** O correio
   chega por SMTP à periferia de correio da Cloudflare, que pode estar em
   qualquer parte do mundo (o Email Routing não tem opção regional); é cifrado
   com TLS quando o servidor de envio o suporta. A Cloudflare regista a
   mensagem na análise do Email Routing.
2. **Da Cloudflare para o serviço.** O Email Routing entrega a mensagem ao
   código do serviço (um Cloudflare Worker), que pode correr fora do EEE.
   Recusa o correio para endereços desconhecidos, em pausa ou eliminados e o
   correio demasiado grande, guarda a mensagem em bruto no R2 na UE, e põe
   em fila uma referência para ela. Enquanto um operador retém o correio
   durante um incidente, recusa o correio com uma resposta temporária `421`
   antes de guardar seja o que for, para que os remetentes tentem mais tarde
   e nada se perca.
3. **Da fila para a caixa.** O armazenamento próprio da caixa, na UE,
   interpreta a mensagem, regista-a, indexa-a para pesquisa e aplica a
   política de remetentes: o correio de um remetente da lista de remetentes
   autorizados é entregue; o resto fica em quarentena. As entregas que
   continuam a falhar aguardam reparação como entregas falhadas.
4. **Da caixa para os seus agentes.** Os seus agentes chamam a API do
   serviço por HTTPS com as suas próprias credenciais e leem apenas as
   caixas a que têm acesso. O que fazem a seguir com o correio, e a que
   serviços o passam, cabe à organização descrever.
5. **Da Banquinha para o serviço.** Os seus utilizadores da Banquinha criam
   caixas, agentes, credenciais e acessos, definem a política de remetentes
   (acrescentar um remetente à lista de remetentes autorizados liberta o
   correio desse remetente em quarentena), e encontram e apagam o correio de
   uma pessoa, através de uma ligação interna da Cloudflare, não pela
   Internet pública. A Banquinha recebe apenas metadados.
6. **Registos.** A Cloudflare regista cada pedido e cada mensagem como se
   descreve abaixo.
7. **Apagamento.** Uma execução programada a cada 15 minutos apaga o que
   chegou ao fim do seu prazo; o apagamento a pedido e a eliminação de uma
   caixa removem correio quando pedidos.

## Prazos de conservação

O serviço aplica estes prazos com uma execução programada a cada 15
minutos. Um atraso acumulado escoa-se ao longo de várias execuções, pelo que
um prazo é o momento mais cedo em que os dados saem, não um momento exato.
Um prazo de conservação encurtado aplica-se ao correio já guardado, a partir
da execução seguinte.

| Dados | Conservados | Contados a partir de |
| --- | --- | --- |
| Correio entregue e tudo o que dele deriva (anexos, etiquetas, decisões, leituras, índice de pesquisa) | O prazo de conservação da caixa, que a organização escolhe: 90 dias se não definir nenhum, no mínimo 7 dias, no máximo 730 dias (2 anos) | A entrega (uma libertação da quarentena conta como entrega) |
| Conteúdo em quarentena (corpo, anexos, correio em bruto) | 30 dias, depois um registo mínimo até terminar o prazo de conservação | A chegada |
| Auditoria das ações dos agentes | 365 dias | Cada ação |
| Contadores diários de leituras | 90 dias | O seu dia |
| Utilizador que alterou a lista de remetentes autorizados | 365 dias, depois substituído por `removed` | A alteração |
| Histórico de alterações da lista de remetentes autorizados | Enquanto a caixa existir; um apagamento por remetente substitui nele esse endereço exato | A alteração |
| Auditoria das instruções dos seus utilizadores, com os seus detalhes (a parte local de um endereço, o nome de um agente), que não são anonimizados com o agente | 365 dias | Cada chamada |
| Entregas falhadas | 14 dias | A chegada |
| Correio em bruto aceite mas nunca guardado pela sua caixa | 14 dias | A chegada |
| Nome, descrição, etiqueta e hash do token de agentes eliminados e credenciais terminadas | 365 dias, depois anonimizados | A eliminação, revogação ou expiração |
| Credenciais dos agentes | 90 dias por omissão, no máximo 365 dias, depois recusadas | A emissão |
| Respostas guardadas para ações repetidas | 1 dia | A ação |
| Uma mensagem eliminada por um agente com o âmbito `delete` (oculta aos agentes, recuperável por um proprietário ou administrador) | 24 horas, depois apagada como num apagamento por identificador | A eliminação |
| Registo de apagamentos (só identificadores) | 60 dias | O apagamento ou a purga |
| Qualquer ficheiro de correio guardado (uma regra de salvaguarda do armazenamento) | 760 dias | O carregamento |
| Partes locais dos endereços | Para sempre, como marcas de exclusão, para que um endereço nunca seja dado a outra caixa | A criação |

O serviço também dá um alerta se uma caixa eliminada não for purgada no
prazo de 6 horas; a promessa é de 2 dias. O correio que tem de guardar por
obrigações legais próprias, como as faturas nos termos do artigo 52.º do
Código do IVA, pertence ao seu próprio arquivo: uma caixa é uma fila de
trabalho, não um arquivo.

A Cloudflare guarda as cópias abaixo durante os seus próprios prazos.

### As cópias da própria Cloudflare

Cópias que a Cloudflare guarda e que o nosso código não pode apagar. São
dados da organização, tratados por sua instrução para operar e proteger o
serviço (artigo 32.º do RGPD), e expiram por si.

| Cópia | O que contém | Conservada |
| --- | --- | --- |
| Workers Logs, incluindo os registos de invocação | Por cada pedido e cada mensagem: o endereço IP de cliente dos seus agentes, o remetente e o destinatário do envelope. As query strings (texto pesquisado) não são registadas. | 7 dias, em qualquer parte do mundo, não podem ser apagados antes |
| Análise do Email Routing | Por cada mensagem: remetente, destinatário, **assunto**, identificador da mensagem, resultados da autenticação | 31 dias; não pode ser desativada nem encurtada |
| Análise HTTP da zona | O IP de cliente, o caminho, o agente de utilizador e o país de pedidos de agentes por amostragem (provavelmente também a query string) | 31 dias; não pode ser desativada no nosso plano |
| Security Events | O IP, o caminho e a query string de qualquer pedido sobre o qual uma regra de segurança atuou ou que assinalou | 31 dias; não podem ser desativados no nosso plano |
| Workers Issues | Detalhes dos pedidos de invocações que falharam | 7 dias; não podem ser desativados no nosso plano |
| Cópias de recuperação das bases de dados e dos armazenamentos das caixas | Tudo o que contêm, postas fora de uso: nunca lidas, usadas só para uma reposição, depois da qual todos os apagamentos são aplicados de novo | 30 dias |
| Mensagens de fila não consumidas | Endereços do envelope | 4 dias por omissão, 14 dias no máximo |

Separadamente, a Cloudflare usa os dados de tráfego que passam pela sua rede
(**Network Data**) como responsável pelo tratamento para as suas próprias
finalidades, como proteger a sua rede, nos seus próprios termos, não nos
nossos.

## Destinatários

- **Os seus agentes**, os principais que cria e a quem dá acesso a uma
  caixa. Dar acesso é a sua instrução para lhes divulgar o correio dessa
  caixa; são destinatários seus. Os serviços a que passam o correio cabe à
  organização indicar.
- **A GETQUICK**, o Prestador, a sua subcontratante nos termos do acordo de
  subcontratação. O seu pessoal (os dois cofundadores) só lê conteúdo por
  instrução documentada da organização (uma cópia de acesso, a devolução do
  seu correio) ou para repor o serviço.
- **A Cloudflare, Inc.**, subcontratante ulterior da GETQUICK, que aloja e
  opera todo o serviço, e os subcontratantes da própria Cloudflare (a sua
  lista publicada indica, para a Developer Platform, a Google LLC e a Oracle
  America além das suas afiliadas). As alterações à lista são-lhe
  comunicadas no prazo de 2 dias a contar do aviso da Cloudflare, e pode
  opor-se (cláusula S4).
- **A Banquinha**, um produto da mesma empresa, através da qual os seus
  utilizadores dão instruções. Recebe apenas metadados, nunca o conteúdo do
  correio entregue.
- **Mais ninguém.** O serviço não envia correio nem passa correio a nenhum
  outro serviço.

## Transferências

O correio e os registos que o serviço guarda são conservados na UE; podem ser
tratados fora do EEE, incluindo nos EUA: na periferia de correio da
Cloudflare, no código do serviço e nos Workers Logs, que são guardados em
qualquer parte do mundo. A transferência assenta primeiro na certificação da
Cloudflare, Inc. ao abrigo do Quadro de Privacidade de Dados UE-EUA (artigo
45.º do RGPD) e, se esta caducar, nas cláusulas contratuais-tipo da UE, que
o acordo de tratamento de dados da Cloudflare aplica automaticamente. Se o
Quadro de Privacidade de Dados deixar de abranger a Cloudflare, Inc.,
avisamo-la no prazo de 10 dias úteis, e pode suspender as transferências ou
pôr fim ao acordo (cláusula S5). Está pendente no Tribunal de Justiça da UE
um recurso contra a decisão de adequação do Quadro (C-703/25 P).

## Medidas de segurança tal como construídas

A lista completa está no anexo III do
[acordo de subcontratação](dpa.pt.md). As medidas que mais pesam nos riscos
para as pessoas em causa:

- **Quem pode ler o correio.** Só os agentes a quem dá acesso leem uma
  caixa, cada um com a sua credencial com prazo (no máximo duas ativas ao
  mesmo tempo, revogáveis de imediato), e cada leitura de um corpo ou anexo
  fica registada. Um acesso indica uma caixa e os seus âmbitos (`read`, `act`, e `delete` só
  com ambos);
  nenhum alcança o correio em quarentena nem a política de remetentes. As
  falhas repetidas de autenticação a partir de um endereço IP são
  bloqueadas. Os agentes de uma organização nunca veem o correio de outra.
- **Quem chega aos seus agentes.** No modo de política por omissão, o correio
  novo fica em quarentena, a não ser que o autor esteja na lista de
  remetentes autorizados da caixa. Uma
  entrada de domínio confia em todos os que podem enviar desse domínio. A
  quarentena de uma caixa guarda no máximo 500 mensagens ou 100 MiB; para lá
  disso, as mensagens em quarentena mais antigas perdem o conteúdo mais
  cedo. Os agentes leem mesmo assim texto em que não se pode confiar: o
  correio de um remetente autorizado pode trazer instruções dirigidas a
  eles, e os seus agentes têm de tratar o correio como dados.
- **Os seus utilizadores.** A Banquinha autentica-os; o serviço verifica a
  sua função em cada alteração, reserva aos proprietários e administradores
  as ferramentas para os pedidos das pessoas em causa, e recusa alterações
  feitas enquanto o apoio da Banquinha tem sessão iniciada como um
  utilizador.
- **Conservação e transmissão.** Conservação na UE; a Cloudflare cifra os
  dados em repouso com AES-256, com chaves que a Cloudflare gere, o que
  protege os suportes físicos, não as leituras através da conta ou do código
  da GETQUICK. HTTPS para os agentes; TLS para o correio quando o servidor de
  envio o suporta; credenciais guardadas como hash SHA-256.
- **Registos e minimização.** Os nossos próprios eventos de registo não
  contêm endereços, assuntos, corpos, texto pesquisado nem tokens, e um
  teste garante-o; as query strings não são registadas e o rastreio está
  desligado.
- **Resiliência e reposição.** Cada caixa tem o seu próprio armazenamento; o
  correio é aceite uma só vez; as entregas falhadas são guardadas para
  reparação; 30 dias de cópias de recuperação, com uma reposição ensaiada
  que aplica primeiro de novo todos os apagamentos.
- **Governação.** A infraestrutura é declarada em código, cada alteração
  passa um conjunto de testes automáticos e corre primeiro num ambiente de
  teste separado, as decisões ficam registadas por escrito, e um
  procedimento de notificação de violações avisa-a de uma violação de dados
  pessoais sem demora injustificada e, o mais tardar, no prazo de 48 horas,
  deixando-lhe tempo para as suas próprias 72 horas perante a CNPD. A
  GETQUICK não tem certificação; a Cloudflare tem certificação ISO/IEC
  27001, 27701 e 27018 e um relatório SOC 2 Tipo II, cujo âmbito não indica
  o Email Routing, os Workflows nem os Workers Logs.

## Direitos das pessoas em causa

- **Acesso.** Os seus proprietários e administradores encontram as
  mensagens de um remetente numa caixa através da Banquinha: metadados,
  etiquetas, os agentes que leram cada uma e o número de decisões, nunca o
  conteúdo. O texto das decisões vem dos seus próprios agentes. Enviamos
  cópias em bruto de mensagens identificadas no prazo de 5 dias úteis a
  contar do seu pedido escrito.
- **Apagamento.** Os seus proprietários e administradores apagam eles
  próprios as mensagens, por mensagem ou por remetente. O correio apagado
  sai do armazenamento ativo de imediato e das cópias de recuperação no
  prazo de 30 dias; os leitores de cada mensagem apagada são devolvidos para
  o artigo 19.º do RGPD.
- **O que o apagamento não alcança**, divulgado para a sua avaliação: as
  menções à pessoa noutras mensagens, decisões ou nomes de etiquetas; o
  remetente na lista atual de remetentes autorizados (retira-o à parte); os
  detalhes da auditoria das instruções; as entregas falhadas e o correio em bruto nunca guardado (até 14 dias); os
  registos e as análises da Cloudflare acima, incluindo o assunto. Use
  etiquetas que indiquem categorias, nunca pessoas, e nomes de funções nos
  endereços (`faturas`, `suporte`), não nomes de pessoas.
- **A oposição, a limitação e os restantes direitos** cabem à organização;
  reencaminhamos para a sua pessoa de contacto qualquer pedido que
  recebamos, e não lhe respondemos.

## Pontos a tratar na sua avaliação

Factos acima que uma AIPD deste tratamento provavelmente terá de ponderar; a
ponderação é sua.

- O assunto na análise do Email Routing (31 dias, não pode ser apagado).
- Categorias especiais e dados relativos a infrações que chegam sem serem
  pedidos.
- As pessoas mencionadas no correio que não sabem que um agente o lê.
- O que os seus agentes fazem e a que fornecedores de modelos de IA passam o
  correio.
- O tratamento fora do EEE, e os registos da Cloudflare guardados em
  qualquer parte do mundo.
- Texto em que não se pode confiar a chegar aos agentes vindo de remetentes
  autorizados.
- Os limites do apagamento, e as partes locais guardadas para sempre como
  marcas de exclusão.
- O prazo de conservação que escolhe para cada caixa.
