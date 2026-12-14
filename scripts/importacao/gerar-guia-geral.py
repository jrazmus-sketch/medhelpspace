#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
Importacao (Karina 2026-12-14, item 6): gera o guia geral da importacao, "Guia geral de importacao, versao 1":

  guia-geral-importacao-v1.docx   um unico documento com tudo o que ela pediu: modelos Word (individual e em lote),
                                  estrutura dos arquivos ZIP, nomenclatura de documentos, imagens e audios,
                                  identificacao de especialidades, temas e conteudos existentes, importacao individual
                                  e em lote, como acrescentar ou atualizar, tratamento de divergencias e rascunhos,
                                  pre-visualizacao, publicacao e reversao de cada recurso.

Cada afirmacao do guia corresponde ao codigo do importador (app/src/lib/import/*, app/src/actions/importacao*.ts); os
limites numericos estao em app/src/lib/import/modelos-catalogo.ts e tests/import-modelos-instrucoes.test.ts confere
que o guia os traz. O script nao acessa banco, rede nem arquivo de ambiente: so le os nomes dos arquivos que ja existem em
app/src/content/importacao e escreve o .docx ao lado deles.

Uso (sem -I; python-docx esta no site-packages do usuario):
  python scripts/importacao/gerar-guia-geral.py [--saida pasta]
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gerar_simulados_lib as L  # noqa: E402,F401  (reutiliza o documento-base e os estilos do gerador I1)
from gerar_simulados_lib import qo  # noqa: E402

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

VERSAO = 1
LINHA_GUIA = f"Guia geral de importação · versão {VERSAO}"
qo.VERSAO_LINHA = LINHA_GUIA
PASTA_CONTEUDO = Path(__file__).resolve().parents[2] / "app" / "src" / "content" / "importacao"

# Recurso, trecho do nome dos arquivos, versao do modelo, modelo (id e versao) que o importador le
MODELOS = [
    ("Questões oficiais do Revalida", "questoes-oficiais", 2, "MHS-QO · versão 2"),
    ("Pegada INEP", "pegada-inep", 1, "MHS-SQ · versão 1"),
    ("Mini Simulados", "mini-simulados", 1, "MHS-SQ · versão 1"),
    ("Simulados 100Q (MedHelp 60D)", "simulados-100q", 1, "MHS-SQ · versão 1"),
    ("Resumos", "resumos", 1, "MHS-LI · versão 1"),
    ("Revalida Up", "revalida-up", 1, "MHS-LI · versão 1"),
    ("Fórmula MedHelp", "formula-medhelp", 1, "MHS-LI · versão 1"),
    ("Páginas de texto do MedHelp 60D", "paginas-60d", 1, "MHS-LI · versão 1"),
    ("MedVoice (Word e áudios)", "medvoice", 1, "MHS-LI · versão 1"),
    ("Flashcards", "flashcards", 1, "MHS-FC · versão 1"),
]


def arquivos_do_recurso(trecho, versao):
    """Os cinco arquivos Word do recurso, na ordem da pagina; confere que existem na pasta de conteudo."""
    nomes = [
        f"modelo-{trecho}-individual-v{versao}.docx",
        f"modelo-{trecho}-lote-v{versao}.docx",
        f"exemplo-{trecho}-individual-v{versao}.docx",
        f"exemplo-{trecho}-lote-v{versao}.docx",
        f"guia-{trecho}-v{versao}.docx",
    ]
    faltam = [n for n in nomes if not (PASTA_CONTEUDO / n).exists()]
    if faltam:
        raise SystemExit("arquivo do recurso nao encontrado em app/src/content/importacao: " + ", ".join(faltam))
    return nomes


def guia():
    doc = qo.novo_documento("Guia geral", "Importação de conteúdos — guia geral")
    P = lambda t: qo.par(doc, "Corpo", t)
    S = lambda t: qo.par(doc, "Secao", t)
    item = lambda t: qo.par_marca(doc, "•", t)
    passo = lambda n, t: qo.par_marca(doc, f"{n}.", t)
    negrito = lambda t: qo.par(doc, "Corpo", [("b", t)])

    def arvore(linhas):
        for ln in linhas:
            p = qo.par(doc, "Anotacao", ln)
            for r in p.runs:
                r.font.name = "Consolas"

    def tabela(linhas):
        qo.tabela(doc, linhas, negrito_cabecalho=True)

    qo.par(doc, "Title", "Importação de conteúdos — guia geral")
    qo.par(doc, "Chamada", LINHA_GUIA)
    qo.par(doc, "Pequeno", "Este guia reúne, em um só documento, as instruções para usar o importador do painel administrativo. Os modelos em Word, os exemplos preenchidos e os guias de cada recurso estão em Importar › Modelos e instruções de importação.")

    S("Antes de começar")
    P("Quatro regras valem para todos os recursos.")
    item("A importação só cria rascunhos. Nada é publicado sem a sua confirmação explícita, e as páginas publicadas só mudam na publicação.")
    item("Nenhuma área, especialidade, tema ou classificação é criada por uma importação. O importador procura o que já existe pelo nome.")
    item("O que não está no documento não é apagado nem alterado. A única exceção é o MemoreCards, em que o .zip é o conjunto completo de cada tema.")
    item("Quando o importador não tem certeza, ele pergunta: o item fica em “Precisa de conferência” e a escolha é sua. O que ele não reconhece é listado, nunca descartado em silêncio.")
    P("O caminho é sempre o mesmo:")
    passo(1, "Baixe o modelo do recurso e o guia de preenchimento.")
    passo(2, "Preencha o modelo, mantendo no início do documento a linha de versão do modelo.")
    passo(3, "Em Importar, escolha o recurso e envie o arquivo. A análise lê o arquivo, compara com o que já está publicado e não grava nada.")
    passo(4, "Confira a lista de itens, resolva as conferências e corrija no documento o que deu erro.")
    passo(5, "Crie os rascunhos. Nenhuma página publicada muda.")
    passo(6, "Pré-visualize e publique, com confirmação explícita. Se for preciso desfazer, use a reversão do recurso (seção 8).")

    # ─────────────────────────────────────────────────────────────────────────────────────────────────
    S("1. Modelos Word")
    P("Cada recurso de texto tem um modelo individual e um modelo em lote, um exemplo preenchido de cada um e um guia de preenchimento. O modelo individual e o modelo em lote são o mesmo modelo: o individual traz um item só (uma questão, uma aula, um tema de Flashcards) e o em lote traz vários, em sequência.")
    P("Mantenha no início do documento a linha de versão do modelo (por exemplo, “Modelo MHS-QO · versão 2”): é por ela que a importação sabe qual modelo foi usado. Se uma versão nova do modelo for publicada, baixe-a de novo antes de preencher.")
    linhas = [["Recurso", "Modelo", "Arquivos para baixar"]]
    for nome, trecho, versao, modelo in MODELOS:
        linhas.append([nome, modelo, arquivos_do_recurso(trecho, versao)])
    linhas.append(["AudioCards (áudio)", "MHS-AC · versão 1", ["guia-audiocards-v1.docx (não há modelo em Word: o recurso é um .zip de áudios)"]])
    linhas.append(["MemoreCards (imagens)", "—", ["Não há modelo nem guia em Word: o recurso é um .zip de imagens. A estrutura está na seção 2."]])
    for arq in ("guia-audiocards-v1.docx",):
        if not (PASTA_CONTEUDO / arq).exists():
            raise SystemExit(arq + " nao encontrado")
    tabela(linhas)
    P("Os guias dos recursos explicam o preenchimento campo a campo. Para copiar o nome exato de cada tema, baixe também a lista de áreas, especialidades e temas (uma planilha CSV, gerada na hora a partir do cadastro da plataforma), com a linha de classificação pronta para colar no Word.")

    # ─────────────────────────────────────────────────────────────────────────────────────────────────
    S("2. Estrutura dos arquivos ZIP")
    P("Três importações recebem um .zip: MedVoice (Word e áudios), AudioCards (áudios) e MemoreCards (imagens). Em todos os outros recursos, envie só o arquivo Word (.docx).")

    negrito("MedVoice: Word e áudios")
    arvore(["roteiros-medvoice.zip",
            "├─ avc-isquemico-medvoice.md.docx",
            "├─ avc-isquemico_M.mp3",
            "├─ meningites.docx",
            "└─ meningites_M.mp3"])
    item("O .zip pode ter até 1024 MB e cada áudio .mp3, até 100 MB. Precisa ter ao menos um arquivo Word (.docx); pastas dentro do .zip são aceitas.")
    item("São ignorados: a pasta __MACOSX, os arquivos temporários do Word (nomes que começam com ~$) e os arquivos ocultos (nomes que começam com ponto).")
    item("O áudio é ligado à aula pela linha “Áudio:” da ficha, com o nome do arquivo. Maiúsculas, acentos e o sufixo _M não contam na comparação.")
    item("Se o Word tem uma só aula e não tem a linha “Áudio:”, vale o nome do documento: avc-isquemico-medvoice.md.docx combina com avc-isquemico_M.mp3.")
    item("Uma aula nova exige áudio. O áudio novo fica em armazenamento protegido e só passa a valer na publicação.")

    negrito("AudioCards: áudios")
    arvore(["audios-audiocards.zip",
            "├─ bradiarritmias_A.mp3",
            "├─ obstetricia__puerperio_A.mp3",
            "└─ cirurgia-geral/",
            "   └─ apendicite-A.mp3"])
    item("Só arquivos .mp3, verificados pelo conteúdo e não só pela extensão: até 400 por .zip e 100 MB cada.")
    item("Qualquer outro arquivo (imagens, documentos, pastas, arquivos de sistema como __MACOSX, ._*, .DS_Store e Thumbs.db) fica de fora e aparece na lista de arquivos ignorados. Isso não impede a importação dos .mp3.")
    item("O nome do arquivo diz qual é o AudioCard: o tema seguido de _A, como em bradiarritmias_A.mp3. O tema é escrito em minúsculas, sem acentos, com as palavras ligadas por hífen.")
    item("Quando o mesmo tema existe em mais de uma especialidade, escreva a especialidade antes do tema, separada por dois sublinhados: cirurgia-geral__apendicite-A.mp3. Uma pasta no .zip também ajuda, mas não substitui o nome.")
    item("Um arquivo terminado em _M é gravação de MedVoice e é recusado como erro.")
    item("Tema não encontrado, ambíguo ou de outra especialidade: o item vai para conferência e você escolhe o AudioCard na lista, com sugestões por semelhança de nome. Dois arquivos para o mesmo AudioCard: os dois são recusados como erro.")

    negrito("MemoreCards: imagens")
    arvore(["memorecards.zip",
            "└─ Cirrose/",
            "   ├─ 01.webp",
            "   ├─ 02.webp",
            "   └─ 03.webp"])
    item("O .zip pode ter até 200 MB e até 2000 imagens, com até 100 cartas por tema.")
    item("Cada pasta é um tema e precisa ter o nome de um tema existente do Revalida Up (o título da página sem “Revalida Up”). Maiúsculas e minúsculas não importam; os acentos precisam ser os mesmos. Uma pasta externa comum, que envolva todas as outras, é ignorada.")
    item("O nome de cada imagem começa pelo número da ordem (01.webp, 02.webp…). Formatos WebP, PNG ou JPEG (.webp, .png, .jpg, .jpeg), até 10 MB cada, verificados pelo conteúdo.")
    item("Arquivos soltos na raiz do .zip e arquivos de sistema são ignorados e listados. Número de ordem repetido, subpasta dentro da pasta do tema e arquivo que não é imagem são sinalizados na análise.")
    item("O .zip é o conjunto completo de cada tema: as cartas que não estão na pasta aparecem como “retiradas” no rascunho, e a versão anterior fica no histórico. Os temas que não estão no .zip não mudam.")
    item("Pasta sem tema, ou com nome que serve a mais de um tema: Precisa de conferência, e nada é criado. Tema com rascunho em andamento: não é substituído.")

    # ─────────────────────────────────────────────────────────────────────────────────────────────────
    S("3. Nomenclatura dos documentos, imagens e áudios")
    P("O nome só importa onde o importador o usa para reconhecer o item. Em todo o resto, o importador lê o conteúdo.")
    tabela([
        ["Item", "Regra"],
        ["Documentos Word", "O nome do arquivo não identifica o conteúdo: quem identifica é o texto de dentro (título, classificação, número). O nome fica guardado no histórico da importação. A exceção é o MedVoice, em que o nome do documento pode combinar com o do áudio."],
        ["Questões oficiais", "Edição e número original da questão (e o caderno, quando houver)."],
        ["Mini Simulados", "Especialidade, simulado e número, como em “Pneumologia | Simulado 3 · Questão 5”."],
        ["Simulados 100Q", "Simulado e número, como em “Simulado 100Q 2 · Questão 14”."],
        ["Pegada INEP", "Simulado e número, mais a linha de origem (banca | Questão original N | ano), que precisa ser igual à da questão publicada."],
        ["Aulas", "O título da aula (Título 1 do Word) é o nome da aula. As páginas se chamam “<Tema> Resumos”, “<Tema> Revalida Up”, “<Tema> Fórmula” e “<Especialidade> MedVoice”; o título é comparado sem o sufixo do recurso."],
        ["Flashcards", "A ficha traz “specialty: pneumologia” e “subject: Abscesso Pulmonar” (a especialidade e o tema), seguidos dos cartões numerados (“Card 1”, “Card 2”…): a pergunta, uma linha em branco e a resposta."],
        ["Imagens dos documentos Word", "Nas questões, nos simulados e nas aulas, as imagens ficam dentro do próprio Word, sem arquivo separado: não há .zip de imagens para esses recursos. Cada imagem pode ter até 10 MB."],
        ["Imagens dos MemoreCards", "Dentro do .zip, uma pasta por tema (com o nome do tema) e, em cada pasta, imagens cujo nome começa pelo número da ordem: 01.webp, 02.webp, 03.webp."],
        ["Áudios", "Só .mp3. AudioCards: tema_A.mp3, ou especialidade__tema_A.mp3 quando há dúvida. MedVoice: o nome do áudio combina com o da aula e costuma terminar em _M (avc-isquemico_M.mp3); o sufixo _M não conta na comparação."],
    ])

    # ─────────────────────────────────────────────────────────────────────────────────────────────────
    S("4. Identificação de especialidades, temas e conteúdos existentes")
    P("O importador não adivinha e não cria: procura o que já existe pelo nome e só atualiza o que encontra com segurança.")
    item("Áreas, especialidades e temas: o nome escrito no documento (ou no nome do arquivo ou da pasta) é comparado com o cadastro da plataforma. A comparação ignora maiúsculas e minúsculas e acentos; nas pastas dos MemoreCards, só as maiúsculas e minúsculas são ignoradas.")
    item("Questões oficiais: pela edição e pelo número original (e pelo caderno, quando houver), nunca pela posição no arquivo. Todas as cópias da questão nas páginas de Questões são atualizadas juntas.")
    item("Simulados: pelo número do simulado e pelo número da questão (e, nos Mini Simulados, pela especialidade).")
    item("Aulas: o tema da ficha leva à página do recurso para esse tema, e a aula é reconhecida pelo título. Se o tema, a linha “Página:” e o título apontam para destinos diferentes, o item vai para conferência. Se o título mudou, é a mesma aula com o título alterado, nunca uma aula nova.")
    item("Flashcards: pela especialidade, pelo baralho, pelo grupo (o tema) e, dentro do grupo, pela pergunta (a frente do cartão).")
    item("AudioCards: pelo tema que está no nome do arquivo. MemoreCards: pela pasta, que é o tema.")
    item("Quando um nome pode apontar para mais de um destino, o item vai para conferência e a escolha é sua. Quando não aponta para nenhum, o item aparece como Erro de identificação, e você corrige o nome no documento.")
    P("Para copiar o nome exato de cada tema, use a lista de áreas, especialidades e temas, em Importar › Modelos e instruções de importação.")

    # ─────────────────────────────────────────────────────────────────────────────────────────────────
    S("5. Importação individual e em lote")
    item("Individual: o arquivo traz um item só (uma questão, uma aula, um tema de Flashcards, um áudio). Se trouxer mais, a análise avisa que o modo não confere com o arquivo.")
    item("Em lote: o mesmo modelo, com vários itens em sequência. As regras são as mesmas; só muda a quantidade.")
    item("Nos Flashcards, o modo individual aceita um tema só. Nos MemoreCards não há modo individual: cada pasta do .zip é um tema.")
    P("Limites de cada arquivo:")
    tabela([
        ["Recurso", "Limite"],
        ["Questões oficiais", "Até 300 questões por arquivo; até 10 imagens por enunciado, de até 10 MB cada, dentro do Word."],
        ["Pegada INEP, Mini Simulados e Simulados 100Q", "Até 600 questões por arquivo; até 10 imagens por enunciado, de até 10 MB cada, dentro do Word."],
        ["Resumos, Revalida Up, Fórmula MedHelp e Páginas de texto do MedHelp 60D", "Até 250 aulas por arquivo; figuras de até 10 MB cada, dentro do Word."],
        ["MedVoice", "Até 250 aulas por arquivo; .zip de até 1024 MB; cada áudio .mp3 de até 100 MB."],
        ["Flashcards", "Até 6000 cartões por arquivo."],
        ["AudioCards", "Até 400 arquivos .mp3 por .zip, de até 100 MB cada."],
        ["MemoreCards", "Até 200 MB e 2000 imagens por .zip; até 100 cartas por tema; até 10 MB por imagem."],
    ])

    # ─────────────────────────────────────────────────────────────────────────────────────────────────
    S("6. Acrescentar ou atualizar conteúdos")
    item("Acrescentar: um item que ainda não existe aparece como Novo. Uma questão nova exige a linha de classificação (Área · Especialidade · Tema); um cartão novo entra no fim do grupo do tema; uma aula MedVoice nova entra no fim da página e exige áudio.")
    item("Atualizar: um item que já existe é atualizado no lugar, sem trocar de identidade, e a tela mostra o antes e o depois. Um item idêntico ao publicado aparece como Existente sem alterações, e não há nada a fazer.")
    item("O que não está no documento não é apagado nem alterado. A falta de um item, ou de um bloco da questão, nunca remove o que já está publicado. A exceção é o MemoreCards, em que o .zip é o conjunto completo de cada tema.")
    item("Nenhuma área, especialidade, tema ou classificação é criada por importação.")
    P("Regras de cada recurso:")
    item("Questões oficiais: os seis blocos (Enunciado, Alternativas, Comentário, Análise das alternativas incorretas, PEGA REVALIDA e Resumo-chave) são atualizados separadamente. A linha de classificação só é exigida de questão nova; uma questão que já existe nunca é reclassificada. Você ainda escolhe o que fazer com cada arquivo: adicionar e atualizar, adicionar somente o que ainda não existe, ou atualizar somente o que já existe.")
    item("Simulados: a composição e a ordem de cada simulado não mudam. Nos Simulados 100Q, uma questão nova só entra se continuar a sequência da página, até a 100.")
    item("Aulas: a aula é reconhecida pelo título, e as aulas da página que não estão no arquivo continuam como estão. Marca-texto não é reproduzido e vai para conferência.")
    item("Flashcards: a importação nunca aposenta nem apaga cartão, não cria grupo e não mexe no baralho gratuito de 50 cartões nem nas transcrições e nos áudios dos AudioCards.")
    item("AudioCards: a importação não escreve a transcrição, não cria AudioCard e não suspende áudio. O áudio novo só vale na publicação, com endereço novo; o anterior continua no histórico.")

    # ─────────────────────────────────────────────────────────────────────────────────────────────────
    S("7. Tratamento de divergências")
    P("A análise mostra o que é seguro e o que precisa de decisão. Nada é gravado antes de você decidir.")
    tabela([
        ["Situação", "O que significa", "O que fazer"],
        ["Novo", "O item ainda não existe e será acrescentado.", "Conferir e incluir no rascunho."],
        ["Existente com alterações", "O item existe e o documento traz diferenças: a tela mostra o antes e o depois.", "Conferir a diferença e incluir no rascunho."],
        ["Existente sem alterações", "O item existe e é idêntico ao publicado.", "Nada a fazer."],
        ["Precisa de conferência", "O importador não tem certeza do destino.", "Escolher o destino na lista, ou corrigir o documento."],
        ["Erro de identificação", "Não foi possível identificar o item (tema, página ou número).", "Corrigir o nome no documento (use a lista de temas) e enviar de novo."],
    ])
    item("Formatação que o importador não reproduz (por exemplo, marca-texto, tabela com células mescladas, lista numerada automática, link ou campo do Word, imagem junto de texto no mesmo parágrafo) é sinalizada antes da publicação. O item só é importado depois que você corrige o documento ou o desmarca; nada é descartado em silêncio.")
    item("O negrito, inclusive o de um parágrafo inteiro, é reproduzido na publicação.")
    item("Alteração de gabarito ou de anulação: entra no rascunho, com aviso, mas a página só é publicada pelo editor da página, onde o motivo é registrado. Uma importação nunca desfaz uma anulação nem uma retificação oficial do Inep: nesses casos o bloco Alternativas e gabarito não é importado, e a mudança, se for desejada, é feita no editor de páginas.")
    item("Página com rascunho em andamento (questões, aulas e MemoreCards): a importação não sobrescreve o rascunho. Publique ou descarte o rascunho antes.")
    item("O mesmo arquivo já importado antes: a tela avisa e mostra o link da importação anterior, sem bloquear.")
    item("Alterações controladas do Word ainda não aceitas: aceite ou rejeite todas no Word e envie o arquivo de novo.")
    item("Seções ignoradas (por exemplo, Referências e Uso interno) e arquivos ignorados em um .zip são listados, não importados.")

    # ─────────────────────────────────────────────────────────────────────────────────────────────────
    S("8. Rascunhos, pré-visualização, publicação e reversão")
    negrito("Rascunhos")
    P("Ao confirmar a gravação, a importação cria rascunhos, e as páginas publicadas continuam como estão. “Cancelar a importação” descarta os rascunhos que ninguém alterou depois; o conteúdo publicado não muda e o registro da importação fica no histórico.")
    negrito("Pré-visualização")
    P("Na tela da importação, “Pré-visualizar” abre a página com o rascunho, como ela ficará, sem publicar. Nos MemoreCards, a prévia fica na página de cada tema.")
    negrito("Publicação")
    P("A publicação é sempre explícita. Você escolhe publicar uma página, as selecionadas ou todas as validadas, e uma janela de confirmação lista o que será publicado. Cada publicação gera uma versão no histórico da página. Nos AudioCards, o áudio publicado só muda na publicação. Nos MemoreCards, cada tema é publicado com “Publicar e substituir”, na página do tema.")
    negrito("Reversão")
    P("Nada é apagado: cada publicação gera uma versão no histórico, e respostas, Revisão, Meu Plano e demais registros dos alunos nunca são revertidos.")
    item("Questões, simulados, aulas em Word e Flashcards: na tela da importação, “Reverter a importação”, em duas etapas. Primeiro são criados os rascunhos de reversão, em que cada página volta à versão que tinha antes da importação (nada muda para os alunos). Depois você pré-visualiza e publica a reversão, com confirmação.")
    item("Proteções: uma página publicada de novo depois da importação não é revertida; uma página com outro rascunho em andamento fica de fora; páginas que dividem uma questão são revertidas e publicadas juntas; se a reversão muda um gabarito ou uma anulação, ela é publicada pelo editor da página, onde o motivo é registrado.")
    item("Questões oficiais: além da reversão da importação inteira, cada questão pode ser restaurada separadamente (“Restaurar esta questão”), o que cria um rascunho. A restauração é recusada se a página mudou depois.")
    item("AudioCards: a reversão é em duas etapas, com escuta. Prepare a reversão (nada muda para os alunos), ouça o áudio que voltaria e confirme; dá para cancelar a preparação. O áudio importado continua no histórico do AudioCard. Se o áudio foi trocado depois da importação, a reversão é recusada.")
    item("MemoreCards: não há reversão da importação inteira. Cada tema tem o seu histórico de versões, na página do tema em MemoreCards; restaurar uma versão cria um rascunho, que você pré-visualiza e publica.")

    S("Versão deste guia")
    P(f"Este é o guia geral de importação, versão {VERSAO}. Quando um importador mudar, o guia é atualizado e a versão sobe.")
    return doc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--saida", default=str(PASTA_CONTEUDO))
    a = ap.parse_args()
    saida = Path(a.saida)
    saida.mkdir(parents=True, exist_ok=True)
    caminho = saida / f"guia-geral-importacao-v{VERSAO}.docx"
    guia().save(str(caminho))
    print("  ", caminho.name)


if __name__ == "__main__":
    main()
