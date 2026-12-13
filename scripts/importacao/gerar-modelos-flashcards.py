#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
Importacao I5 (Karina 2026-12-13): gera os documentos Word da importacao de Flashcards (Modelo MHS-FC, versao 1), 5 no total:

  modelo-flashcards-individual-v1.docx   modelo em branco, um tema (grupo) com tres cartoes
  modelo-flashcards-lote-v1.docx         modelo em branco, dois temas, dois cartoes cada
  exemplo-flashcards-individual-v1.docx  conteudo ATUAL da plataforma (copia de teste): um tema
  exemplo-flashcards-lote-v1.docx        conteudo ATUAL da plataforma: tres temas de tres especialidades
  guia-flashcards-v1.docx                guia de preenchimento (obrigatorio x opcional, o que a importacao faz)

O layout e o das entregas reais dela (22/09/2026): "===FILE: x.md===", "specialty: <especialidade> subject: <tema>",
"Card N", a pergunta, uma linha em branco, a resposta.

Modo de fidelidade (nao grava nada em app/): um .docx por baralho publicado com TODOS os cartoes, para o teste
app/scripts/importacao/fidelidade-flashcards.ts (importar cada um deve dar "sem alteracoes").

Uso (sem -I; python-docx esta no site-packages do usuario):
  python scripts/importacao/gerar-modelos-flashcards.py --dump fcdump.json [--saida pasta]
  python scripts/importacao/gerar-modelos-flashcards.py --dump fcdump.json --fidelidade pasta-de-saida

fcdump.json: leitura somente-leitura da COPIA de teste (baralhos, grupos e cartoes). Nao acessa banco nem rede.
"""
import argparse
import html as htmllib
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gerar_simulados_lib as L  # noqa: E402  (reutiliza o documento-base e os estilos do gerador I1)
from gerar_simulados_lib import qo  # noqa: E402

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

TEMPLATE_ID = "MHS-FC"
TEMPLATE_VERSION = 1
LINHA_MODELO = f"Modelo {TEMPLATE_ID} · versão {TEMPLATE_VERSION} · Flashcards"
qo.VERSAO_LINHA = f"Modelo {TEMPLATE_ID} · versão {TEMPLATE_VERSION}"
NOTA_EXEMPLO = ("Conteúdo atual da plataforma em 13/12/2026. Ao importar este arquivo, o resultado esperado é “sem alterações” "
                "em todos os cartões: ele serve para conferir o formato e para ver como a importação lê cada parte.")


def novo(rodape, titulo_core, notas):
    doc = qo.novo_documento(rodape, titulo_core)
    qo.par(doc, "Title", "Flashcards — importação")
    qo.par(doc, "Chamada", LINHA_MODELO)
    for n in notas:
        qo.par(doc, "Pequeno", n)
    return doc


def salvar(doc, caminho):
    caminho.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(caminho))
    print("  ", caminho.name)


def h2(doc, texto):
    try:
        doc.add_paragraph(texto, style="Heading 2")
    except KeyError:
        p = doc.add_paragraph()
        p.add_run(texto).bold = True


def normal(doc, texto=""):
    p = doc.add_paragraph(style="Normal") if "Normal" in [s.name for s in doc.styles] else doc.add_paragraph()
    if texto:
        p.add_run(texto)
    return p


def tema(doc, arquivo, especialidade, assunto, cartoes):
    """Um tema no layout dela. cartoes = [(pergunta, resposta)]"""
    h2(doc, f"===FILE: {arquivo}===")
    h2(doc, f"specialty: {especialidade} subject: {assunto}")
    for i, (q, a) in enumerate(cartoes, 1):
        h2(doc, f"Card {i}")
        normal(doc, q)
        normal(doc)
        normal(doc, a)


def sem_p(h):
    """O texto publicado de um cartao, sem o <p> solto que alguns cartoes antigos trazem."""
    h = (h or "").strip()
    m = re.fullmatch(r"<p>(.*)</p>", h, re.S)
    if m and "<p" not in m.group(1):
        h = m.group(1)
    return htmllib.unescape(h)


def slug_arquivo(texto):
    return re.sub(r"[^a-z0-9]+", "-", texto.lower().encode("ascii", "ignore").decode()).strip("-")


# ═══════════════════════════ modelos em branco ═══════════════════════════
def modelo(temas, cartoes):
    nome = "individual" if temas == 1 else "lote"
    doc = novo(f"Modelo {nome}", f"Flashcards — modelo {nome}", [
        "Como usar: troque cada texto entre colchetes pelo conteúdo e apague os cartões que não for usar. O arquivo com texto entre colchetes não é importado.",
        "Um tema por bloco (“specialty: … subject: …”); o nome do tema é o do grupo do baralho. Em cada cartão: a pergunta, uma linha em branco e a resposta.",
    ])
    for t in range(1, temas + 1):
        tema(doc, f"[nome-do-tema{'' if temas == 1 else '-' + str(t)}].md", "[especialidade]", "[tema]",
             [("[pergunta do cartão]", "[resposta do cartão]") for _ in range(cartoes)])
    return doc


# ═══════════════════════════ exemplos ═══════════════════════════
def carregar(dump):
    return json.loads(Path(dump).read_text(encoding="utf-8"))


def escolher(decks, slug_deck, rotulo_grupo=None, n=6):
    d = next(x for x in decks if x["slug"] == slug_deck)
    g = next((g for g in d["groups"] if rotulo_grupo is None or g["label"] == rotulo_grupo), d["groups"][0])
    return d, g, [(sem_p(c["text"]), sem_p(c["answer"])) for c in g["cards"][:n]]


def exemplo(decks, individual):
    nome = "individual" if individual else "lote"
    doc = novo(f"Exemplo {nome}", f"Flashcards — exemplo {nome}", [NOTA_EXEMPLO])
    escolhas = [("pneumologia-flashcards", "Asma")] if individual else [("pneumologia-flashcards", "Asma"), ("cardiologia-flashcards", None), ("pediatria-flashcards", None)]
    for slug, grupo in escolhas:
        d, g, cartoes = escolher(decks, slug, grupo, 6 if individual else 4)
        tema(doc, f"{slug_arquivo(g['label'])}.md", d["sslug"], g["label"], cartoes)
    return doc


# ═══════════════════════════ guia ═══════════════════════════
def item(doc, texto):
    qo.par_marca(doc, "•", texto)


def guia():
    doc = novo("Guia", "Flashcards — guia de preenchimento", ["Guia do modelo MHS-FC versão 1. Os modelos em branco, os exemplos e este guia ficam em Admin › Conteúdo › Importar, em “Modelos e orientações”."])
    P = lambda t: qo.par(doc, "Corpo", t)
    S = lambda t: qo.par(doc, "Secao", t)

    S("O que a importação faz")
    P("A importação lê o arquivo Word, compara cada cartão com o baralho publicado e grava o resultado no RASCUNHO do baralho. Nada é publicado por ela: você confere, pré-visualiza e publica depois, baralho por baralho, com as mesmas validações do editor de Flashcards. Enquanto não publicar, o que os alunos veem não muda, e a importação pode ser cancelada sem tocar no que está publicado.")

    S("Como o cartão é identificado")
    P("Três níveis: a especialidade (o baralho), o tema (o grupo do baralho) e o cartão, pela frente (a pergunta). A especialidade vem de “specialty:” (o nome ou o identificador, como “pneumologia” ou “cirurgia-geral”) e o tema vem de “subject:”.")
    item(doc, "Tema: precisa ser um grupo que o baralho já tem (maiúsculas, acentos e pontuação não contam). Se não for, o cartão fica em “Precisa de conferência” e você escolhe, na tela, um dos grupos do baralho. A importação nunca cria grupo.")
    item(doc, "Cartão: é o cartão do grupo cuja pergunta é igual. Pergunta igual e resposta igual: “sem alterações”, nada é gravado. Pergunta igual e resposta diferente: a resposta é substituída no mesmo cartão (o cartão, sua posição e o seu histórico de alterações são os mesmos).")
    item(doc, "Pergunta reescrita: se não houver cartão com a pergunta igual, mas houver cartões do grupo parecidos, o cartão fica em “Precisa de conferência” e você escolhe qual cartão publicado ele substitui, ou “cartão novo”. Nada é decidido sozinho.")
    item(doc, "Cartão novo: entra no FIM do grupo, na ordem do arquivo. A ordem dos cartões que já existem não muda.")

    S("O que a importação nunca faz")
    item(doc, "Não aposenta nem apaga cartão: um cartão que o arquivo não menciona continua como está publicado (a tela mostra quantos cartões do tema ficaram de fora). Retirar um cartão é feito no editor, pelas regras de sempre (vai para o baralho “retirados”).")
    item(doc, "Não mexe no baralho gratuito de 50 cartões, na sua seleção nem na sua ordem. Se um cartão do baralho gratuito mudar de texto, a análise avisa; a seleção continua a mesma.")
    item(doc, "Não cria grupo, tema, especialidade nem página, e não reordena grupos nem cartões.")
    item(doc, "Não grava o texto dos AudioCards: as transcrições são geradas dos Flashcards pelo sistema, como sempre. Quando um cartão de um grupo com AudioCard muda, a análise avisa e o painel de AudioCards sinaliza o áudio que pode precisar de revisão; nenhum áudio é suspenso automaticamente.")

    S("Como preencher: obrigatório e opcional")
    linhas = [
        ["Parte", "Obrigatória?", "Como escrever"],
        ["Linha do tema", "Sim", "specialty: pneumologia subject: Asma (em uma linha, ou “specialty:” e “subject:” em duas linhas seguidas)"],
        ["===FILE: nome.md===", "Não", "Separa os arquivos de origem quando vários temas foram reunidos; pode faltar"],
        ["Card N", "Sim", "Um por cartão, em ordem: Card 1, Card 2, …"],
        ["Pergunta (frente)", "Sim", "Um parágrafo logo depois de “Card N”"],
        ["Resposta (verso)", "Sim", "Um parágrafo depois da linha em branco"],
        ["Dica", "Não", "“Dica: texto” em um parágrafo próprio; se faltar, a dica publicada é mantida"],
        ["Pergunta: / Resposta:", "Não", "Rótulos da entrega antiga; com rótulos, cada parte pode ter mais de um parágrafo"],
        ["Referências", "Não", "Fica no arquivo para o controle interno: é ignorada e listada na análise, nunca publicada"],
    ]
    qo.tabela(doc, linhas, negrito_cabecalho=True)

    S("O que é reproduzido e o que precisa de conferência")
    item(doc, "O texto é usado palavra por palavra, sem correção, resumo ou reescrita.")
    item(doc, "Formatação: itálico, sublinhado, sobrescrito, subscrito e negrito parcial são reproduzidos. Parágrafo inteiro em negrito é estilo do Word e não é reproduzido (a análise avisa).")
    item(doc, "Imagem dentro do cartão, tabela e lista numerada automática do Word não são reproduzidas: a análise lista o cartão e a parte afetada, e você decide. Um cartão com tabela não é importado.")
    item(doc, "Um cartão sem os dois parágrafos (ou com parágrafos a mais, sem rótulos) é um erro de estrutura e fica de fora, com a indicação do número do cartão.")
    item(doc, "Algo que a importação não reconhece nunca é descartado em silêncio: aparece listado na análise.")

    S("Individual e em lote")
    P("O modelo individual tem um tema; o modelo em lote tem vários, um depois do outro, cada um com sua linha “specialty: … subject: …”. O arquivo em lote pode misturar especialidades. O mesmo leitor serve aos dois: a modalidade escolhida na tela só confere se o arquivo tem um tema ou vários. As suas entregas por tema (um arquivo para cada tema) são lidas como estão.")

    S("Versão do modelo")
    P(f"Este guia é do modelo {TEMPLATE_ID}, versão {TEMPLATE_VERSION}. A linha “{LINHA_MODELO}” no início do documento diz a versão: mantenha-a. Um documento sem essa linha (como as suas entregas) também é lido, com as mesmas regras.")
    return doc


# ═══════════════════════════ fidelidade ═══════════════════════════
def fidelidade(decks, saida):
    for d in decks:
        doc = novo("Fidelidade", f"Fidelidade {d['slug']}", [])
        for g in d["groups"]:
            tema(doc, f"{slug_arquivo(g['label'])}.md", d["sslug"], g["label"], [(sem_p(c["text"]), sem_p(c["answer"])) for c in g["cards"]])
        salvar(doc, Path(saida) / f"{d['slug']}.docx")
    return len(decks)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dump", required=True)
    ap.add_argument("--saida", default=str(Path(__file__).resolve().parents[2] / "app" / "src" / "content" / "importacao"))
    ap.add_argument("--fidelidade")
    a = ap.parse_args()
    decks = carregar(a.dump)
    if a.fidelidade:
        print(fidelidade(decks, a.fidelidade), "documentos de fidelidade")
        return
    saida = Path(a.saida)
    salvar(modelo(1, 3), saida / "modelo-flashcards-individual-v1.docx")
    salvar(modelo(2, 2), saida / "modelo-flashcards-lote-v1.docx")
    salvar(exemplo(decks, True), saida / "exemplo-flashcards-individual-v1.docx")
    salvar(exemplo(decks, False), saida / "exemplo-flashcards-lote-v1.docx")
    salvar(guia(), saida / "guia-flashcards-v1.docx")


if __name__ == "__main__":
    main()
