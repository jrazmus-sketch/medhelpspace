#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
Gera os cinco documentos Word da importacao de questoes oficiais do Revalida (Modelo MHS-QO, versao 2):

  modelo-questoes-oficiais-individual-v2.docx   modelo em branco, uma questao
  modelo-questoes-oficiais-lote-v2.docx         modelo em branco, tres questoes em sequencia
  exemplo-questoes-oficiais-individual-v2.docx  conteudo real da plataforma: Revalida 2020, questao 59 (DPOC)
  exemplo-questoes-oficiais-lote-v2.docx        conteudo real da plataforma: 2024.1 Q20 (tabela), 2020 Q18 (anulada), 2025.1 Q26 (DPOC)
  guia-questoes-oficiais-v2.docx                guia de preenchimento

Os arquivos -v1 que ja estao na pasta de saida nao sao tocados por este gerador.

Base: o documento de 183 questoes da Karina (estilos Title, Heading 1, Categoria, Corpo, Opcao, Resposta, Secao,
Anotacao). O corpo do documento e apagado, as imagens e as partes que sobram (miniatura, XML personalizado,
stylesWithEffects) sao removidas do pacote. Os exemplos sao reconstruidos do JSON de producao
(parsed/importacao-2026-12-10/fidelidade/prod-oficiais.json), revertendo o HTML da plataforma exatamente.

Uso (sem -I; python-docx esta no site-packages do usuario):
  python scripts/importacao/gerar-modelos-questoes-oficiais.py [pasta-de-saida]

Variaveis de ambiente opcionais: MHS_QO_BASE (docx de base), MHS_QO_PROD (JSON de producao).
Nao acessa banco de dados nem rede; so le a base e o JSON e grava os cinco arquivos.
"""
import datetime
import html
import json
import os
import re
import sys
from pathlib import Path

from docx import Document
from docx.enum.table import WD_ALIGN_VERTICAL, WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor, Twips

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

# ── caminhos ────────────────────────────────────────────────────────────────────────────────────────────────
AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[1]                      # scripts/importacao -> scripts -> raiz do repositorio
SAIDA = Path(sys.argv[1]) if len(sys.argv) > 1 else RAIZ / "app" / "src" / "content" / "importacao"
BASE = Path(os.environ.get(
    "MHS_QO_BASE",
    r"C:\Users\jrazm\claudebuilds\medhelpspace\parsed\questoes-186-2026-11-28\in\publicacao-183.docx"))
PROD = Path(os.environ.get(
    "MHS_QO_PROD",
    r"C:\Users\jrazm\claudebuilds\medhelpspace\parsed\importacao-2026-12-10\fidelidade\prod-oficiais.json"))

# ── convencoes do modelo v2 (o leitor le exatamente estas) ──────────────────────────────────────────────────
VERSAO_LINHA = "Modelo MHS-QO \u00b7 vers\u00e3o 2"          # "Modelo MHS-QO · versão 2"
TITULO_DOC = "Quest\u00f5es oficiais do Revalida \u2014 importa\u00e7\u00e3o"
SEP = " \u00b7 "                                              # " · "
MARCA_PEGA, MARCA_CERTO, MARCA_RESUMO, MARCA_LISTA, MARCA_RESUMO_FORA = "\u274c", "\u2714", "\u2022", "\u25cf", "\U0001f7e3"
NOTA_OPC = " [opcional]"
NOTA_SECAO_OPC = " [se\u00e7\u00e3o opcional: apague o t\u00edtulo e as linhas se n\u00e3o for usar]"
SECAO_RESUMO = "Resumo-chave"
# Secao interna opcional (referencias): ignorada na importacao, nunca publicada
SECAO_REFERENCIAS = "Refer\u00eancias"
NOTA_REFERENCIAS_MODELO = ("[Opcional. Refer\u00eancias bibliogr\u00e1ficas usadas na elabora\u00e7\u00e3o e na auditoria. "
                           "Ficam no arquivo para o controle interno e nunca s\u00e3o publicadas.]")
NOTA_REFERENCIAS_EXEMPLO = ("[Refer\u00eancias usadas na auditoria, para controle interno. "
                            "Esta se\u00e7\u00e3o \u00e9 ignorada na importa\u00e7\u00e3o e nunca \u00e9 publicada.]")

# Aparencia das marcas, como nos documentos dela (fonte e cor da marca; o texto segue no estilo Anotacao)
MARCA_FMT = {
    MARCA_PEGA: ("Noto Color Emoji", "C44145", 8.5),
    MARCA_CERTO: ("DejaVu Sans", "17634F", 9.5),
}
COR_NOTA = RGBColor.from_string("865621")   # mesma cor do estilo Aviso, para os avisos entre colchetes
COR_CAB_TXT, COR_CAB_FUNDO = "12645E", "DCECE8"
COR_LIN_TXT, COR_LIN_A, COR_LIN_B = "17282D", "FFFFFF", "F2F6F5"
LARGURA_TABELA = 9524                        # twips, como as tabelas dela


class Irreversivel(Exception):
    """O HTML da plataforma tem algo que nao da para reverter exatamente."""


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
#  Documento base
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
def novo_documento(rodape: str, titulo_core: str):
    doc = Document(str(BASE))
    corpo = doc.element.body
    for filho in list(corpo):
        if filho.tag != qn("w:sectPr"):
            corpo.remove(filho)

    # sem imagens nem partes soltas: o pacote so salva o que ainda esta ligado por relacionamento
    soltos = ("/image", "/customXml", "relationships/stylesWithEffects")
    for rid, rel in list(doc.part.rels.items()):
        if rel.reltype.endswith(soltos):
            doc.part.rels.pop(rid)
    pacote = doc.part.package
    for rid, rel in list(pacote.rels.items()):
        if rel.reltype.endswith("/thumbnail"):
            pacote.rels.pop(rid)

    # idioma do texto: portugues do Brasil (corretor ortografico do Word); nao altera fonte, cor nem espacamento
    for lang in doc.styles.element.xpath("w:docDefaults/w:rPrDefault/w:rPr/w:lang"):
        lang.set(qn("w:val"), "pt-BR")

    # cabecalho dela mantido ("MedHelpSpace  /  Revalida"); rodape troca "Caderno comentado" pelo nome do documento
    rod = doc.sections[0].footer.paragraphs[0]
    rod.runs[0].text = VERSAO_LINHA + " \u00b7 " + rodape + "     \u00b7     "

    cp = doc.core_properties
    agora = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0, tzinfo=None)
    cp.title = titulo_core
    cp.author = "MedHelpSpace"
    cp.last_modified_by = ""
    cp.comments = VERSAO_LINHA
    cp.created = agora
    cp.modified = agora
    cp.revision = 1
    cp.language = "pt-BR"
    return doc


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
#  Paragrafos
#  segs = lista de ('t', texto) | ('b', texto negrito) | ('br',) | ('nota', texto de aviso entre colchetes)
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
def _runs(p, segs):
    for seg in segs:
        tipo = seg[0]
        if tipo == "br":
            p.add_run().add_break()
        elif tipo == "t":
            p.add_run(seg[1])
        elif tipo == "b":
            p.add_run(seg[1]).bold = True
        elif tipo == "nota":
            p.add_run(seg[1]).font.color.rgb = COR_NOTA
        else:
            raise ValueError(tipo)


def par(doc, estilo, segs, quebra_pagina=False):
    if isinstance(segs, str):
        segs = [("t", segs)]
    p = doc.add_paragraph(style=estilo)
    if quebra_pagina:
        p.paragraph_format.page_break_before = True
    _runs(p, segs)
    return p


def par_marca(doc, marca, segs):
    """Linha de lista no estilo Anotacao: marca + dois espacos + texto (como nos documentos dela)."""
    if isinstance(segs, str):
        segs = [("t", segs)]
    p = doc.add_paragraph(style="Anotacao")
    if marca in MARCA_FMT:
        fonte, cor, tam = MARCA_FMT[marca]
        r = p.add_run(marca)
        rf = r._r.get_or_add_rPr().get_or_add_rFonts()
        for atr in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
            rf.set(qn(atr), fonte)
        r.font.color.rgb = RGBColor.from_string(cor)
        r.font.size = Pt(tam)
        p.add_run("  ")
    else:
        p.add_run(marca + "  ")
    _runs(p, segs)
    return p


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
#  Tabelas (mesmo visual das tabelas dela: cabecalho sombreado, linhas alternadas; sem negrito direto)
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
def _larguras(linhas, total):
    n = len(linhas[0])
    pesos = [max(10, max(len(c) for ln in linhas for c in ln[i].split("\n"))) for i in range(n)]
    soma = sum(pesos)
    mistos = [0.5 / n + 0.5 * p / soma for p in pesos]
    larg = [int(total * m) for m in mistos]
    larg[-1] += total - sum(larg)
    return larg


def _shd(celula, cor):
    tcpr = celula._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), cor)
    tcpr.append(shd)


def tabela(doc, linhas, larguras=None, negrito_cabecalho=False, tam=9, nao_dividir_linhas=False, manter_junta=False):
    """linhas: lista de linhas; cada celula e uma lista de textos de paragrafo (ou uma string).
    manter_junta: a tabela inteira fica na mesma pagina (so para tabelas pequenas do guia)."""
    linhas = [[c if isinstance(c, list) else [c] for c in ln] for ln in linhas]
    n = len(linhas[0])
    assert all(len(ln) == n for ln in linhas), "tabela com linhas de tamanhos diferentes"
    texto = [["\n".join(c) for c in ln] for ln in linhas]
    larg = larguras or _larguras(texto, LARGURA_TABELA)
    t = doc.add_table(rows=len(linhas), cols=n)
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    t.autofit = False
    for i, w in enumerate(larg):
        t.columns[i].width = Twips(w)
    for ri, ln in enumerate(linhas):
        tr = t.rows[ri]._tr
        trpr = tr.get_or_add_trPr()
        if ri == 0:
            trpr.append(OxmlElement("w:tblHeader"))
        if nao_dividir_linhas:
            trpr.insert(0, OxmlElement("w:cantSplit"))
        for ci, paras in enumerate(ln):
            cel = t.cell(ri, ci)
            cel.width = Twips(larg[ci])
            cab = ri == 0
            _shd(cel, COR_CAB_FUNDO if cab else (COR_LIN_A if ri % 2 == 1 else COR_LIN_B))
            cel.vertical_alignment = WD_ALIGN_VERTICAL.CENTER if (cab or n <= 2) else WD_ALIGN_VERTICAL.TOP
            for pi, txt in enumerate(paras):
                p = cel.paragraphs[0] if pi == 0 else cel.add_paragraph()
                pf = p.paragraph_format
                pf.space_before, pf.space_after, pf.line_spacing = Twips(26), Twips(32), 1.0
                if manter_junta and ri < len(linhas) - 1:
                    pf.keep_with_next = True
                r = p.add_run(txt)
                r.font.size = Pt(tam)
                r.font.color.rgb = RGBColor.from_string(COR_CAB_TXT if cab else COR_LIN_TXT)
                if cab and negrito_cabecalho:
                    r.bold = True
    return t


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
#  Abertura e blocos de questao
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
def abertura(doc, notas):
    par(doc, "Title", TITULO_DOC)
    par(doc, "Chamada", VERSAO_LINHA)
    for n in notas:
        par(doc, "Pequeno", n)


def escrever_questao(doc, q, primeira):
    """q: heading, classificacao, caderno, secundarios, enunciado[], opcoes[], gabarito, secoes[]
    enunciado: ('p', segs) | ('tabela', linhas);  secoes: (titulo, [('p', segs) | ('li', marca, segs)])"""
    par(doc, "Heading 1", q["heading"], quebra_pagina=not primeira)
    par(doc, "Categoria", q["classificacao"])
    if q.get("caderno"):
        par(doc, "Categoria", q["caderno"])
    if q.get("secundarios"):
        par(doc, "Categoria", q["secundarios"])
    for tipo, conteudo in q["enunciado"]:
        if tipo == "p":
            par(doc, "Corpo", conteudo)
        else:
            tabela(doc, conteudo)
    for opc in q["opcoes"]:
        par(doc, "Opcao", opc)
    par(doc, "Resposta", q["gabarito"])
    for titulo, itens in q["secoes"]:
        par(doc, "Secao", titulo)
        for item in itens:
            if item[0] == "p":
                par(doc, "Anotacao", item[1])
            else:
                par_marca(doc, item[1], item[2])


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
#  Modelos em branco
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
def q_modelo():
    nota = lambda t: ("nota", t)
    return {
        "heading": "Revalida [edi\u00e7\u00e3o]" + SEP + "Quest\u00e3o [n\u00famero]",
        "classificacao": [("t", "[\u00c1rea" + SEP + "Especialidade" + SEP + "Tema]"),
                          nota(" [obrigat\u00f3ria para quest\u00e3o nova; sem \u00e1rea: Especialidade" + SEP + "Tema]")],
        "caderno": [("t", "Caderno: [n\u00famero]"), nota(NOTA_OPC)],
        "secundarios": [("t", "Temas secund\u00e1rios: [Tema 1; Tema 2]"), nota(NOTA_OPC)],
        "enunciado": [
            ("p", [("t", "[Enunciado da quest\u00e3o: primeiro par\u00e1grafo]")]),
            ("p", [("t", "[Segundo par\u00e1grafo do enunciado]"), nota(NOTA_OPC)]),
        ],
        "opcoes": [
            [("t", "(A) [texto da alternativa A]")],
            [("t", "(B) [texto da alternativa B]")],
            [("t", "(C) [texto da alternativa C]")],
            [("t", "(D) [texto da alternativa D]")],
            [("t", "(E) [texto da alternativa E]"), nota(NOTA_OPC)],
        ],
        "gabarito": "Gabarito: ([letra])",
        "secoes": [
            ("Coment\u00e1rio", [("p", [("t", "[Texto do coment\u00e1rio. Um par\u00e1grafo para cada par\u00e1grafo.]")])]),
            ("An\u00e1lise das alternativas incorretas", [
                ("p", [("t", "(A) Incorreta. [por que a alternativa A est\u00e1 incorreta]"), nota(NOTA_SECAO_OPC)]),
                ("p", [("t", "(B) Incorreta. [por que a alternativa B est\u00e1 incorreta]")]),
                ("p", [("t", "(C) Incorreta. [por que a alternativa C est\u00e1 incorreta]")]),
            ]),
            ("PEGA REVALIDA", [
                ("li", MARCA_PEGA, [("t", "[erro comum que a quest\u00e3o cobra]"), nota(NOTA_SECAO_OPC)]),
                ("li", MARCA_CERTO, [("t", "[ponto correto que a quest\u00e3o cobra]")]),
            ]),
            (SECAO_RESUMO, [
                ("li", MARCA_RESUMO, [("t", "[ideia-chave da quest\u00e3o]"), nota(NOTA_SECAO_OPC)]),
            ]),
            (SECAO_REFERENCIAS, [
                ("p", [nota(NOTA_REFERENCIAS_MODELO)]),
            ]),
        ],
    }


NOTA_COMO_USAR = ("Como usar: troque cada texto entre colchetes pelo conte\u00fado da quest\u00e3o e apague as linhas marcadas "
                  "com [opcional] que n\u00e3o se aplicam. No t\u00edtulo, a edi\u00e7\u00e3o \u00e9 o ano, com .1 ou .2 quando a prova teve dois "
                  "semestres (por exemplo, 2025.1), e o n\u00famero \u00e9 o da quest\u00e3o na prova oficial, de 1 a 100. O que vem antes do primeiro t\u00edtulo de quest\u00e3o "
                  "n\u00e3o \u00e9 importado. Veja o guia de preenchimento.")
NOTA_ANULADA = ("Quest\u00e3o anulada pelo Inep: troque a linha de gabarito por \u201cGabarito: quest\u00e3o anulada pelo Inep \u2014 "
                "alternativa utilizada internamente para cadastro: (C)\u201d, com a letra da alternativa utilizada internamente para "
                "cadastro. Ela n\u00e3o \u00e9 um gabarito oficial.")
NOTA_TABELA_IMAGEM = ("Tabelas e imagens (at\u00e9 10 por quest\u00e3o) ficam no enunciado, entre os par\u00e1grafos, na ordem em que devem aparecer. "
                      "Na tabela, a primeira linha \u00e9 o cabe\u00e7alho.")


def modelo_individual():
    doc = novo_documento("modelo individual", TITULO_DOC + " (modelo individual)")
    abertura(doc, ["Modelo individual: uma quest\u00e3o por arquivo. " + NOTA_COMO_USAR, NOTA_ANULADA, NOTA_TABELA_IMAGEM])
    escrever_questao(doc, q_modelo(), primeira=True)
    return doc


def modelo_lote():
    doc = novo_documento("modelo em lote", TITULO_DOC + " (modelo em lote)")
    abertura(doc, [
        "Modelo em lote: o arquivo \u00e9 uma sequ\u00eancia de quest\u00f5es no mesmo formato, uma depois da outra. Este modelo mostra tr\u00eas; "
        "copie e cole um bloco para acrescentar outras ou apague os que n\u00e3o for usar. A ordem das quest\u00f5es no arquivo n\u00e3o importa. "
        + NOTA_COMO_USAR, NOTA_ANULADA, NOTA_TABELA_IMAGEM])
    for i in range(3):
        escrever_questao(doc, q_modelo(), primeira=(i == 0))
    return doc


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
#  Exemplos reais: reversao exata do HTML da plataforma
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
esc = lambda s: html.escape(s, quote=False)
_INLINE = re.compile(r"(<strong>|</strong>|<br\s*/?>)")
_OUTRA_TAG = re.compile(r"<[A-Za-z/!]")


def _so_entidades_do_construtor(h):
    """O construtor escapa so & < > (html.escape, quote=False). Outra entidade no HTML (por exemplo &quot;, que algumas
    questoes antigas trazem) nao volta igual: o Word guardaria o caractere e o construtor o escreveria sem entidade."""
    outras = re.findall(r"&(?!amp;|lt;|gt;)#?\w+;", h)
    if outras:
        raise Irreversivel("entidade HTML fora do padrao do construtor: " + outras[0])


def inline_para_segs(h, permitir_negrito=True):
    """HTML de um paragrafo (<strong>, <br />, texto escapado) -> segs. Qualquer outra tag e irreversivel."""
    _so_entidades_do_construtor(h)
    segs, negrito = [], False
    for tok in _INLINE.split(h):
        if tok == "":
            continue
        if tok == "<strong>":
            if not permitir_negrito:
                raise Irreversivel("negrito no enunciado: " + h[:60])
            negrito = True
        elif tok == "</strong>":
            negrito = False
        elif tok.startswith("<br"):
            segs.append(("br",))
        else:
            if _OUTRA_TAG.search(tok):
                raise Irreversivel("tag sem equivalente no Word: " + tok[:80])
            segs.append(("b" if negrito else "t", html.unescape(tok)))
    # confere: voltando para HTML (negritos vizinhos fundidos) sai o mesmo texto
    volta = ""
    for s in segs:
        volta += "<br />" if s[0] == "br" else (f"<strong>{esc(s[1])}</strong>" if s[0] == "b" else esc(s[1]))
    volta = volta.replace("</strong><strong>", "")
    if volta != h:
        raise Irreversivel("ida e volta diferente: " + h[:80])
    return segs


def reverter_enunciado(q_html, numero, edicao, anulada):
    cab, _, resto = q_html.partition("\n")
    esperado = f"<h3><strong>Quest\u00e3o {numero} \u00b7 Revalida {edicao}{' \u00b7 Anulada' if anulada else ''}</strong></h3>"
    if cab != esperado:
        raise Irreversivel(f"cabecalho da questao difere do oficial: {cab!r} != {esperado!r}")
    tok = re.compile(r'<p>(.*?)</p>|<div class="quiz-table-wrap"><table class="quiz-table">(.*?)</table></div>', re.S)
    partes, vistos = [], []
    for m in tok.finditer(resto):
        vistos.append(m.group(0))
        if m.group(1) is not None:
            partes.append(("p", inline_para_segs(m.group(1), permitir_negrito=False)))
        else:
            partes.append(("tabela", reverter_tabela(m.group(2))))
    if "\n".join(vistos) != resto:
        raise Irreversivel("enunciado com trecho fora de <p> e tabela")
    return partes


def reverter_tabela(corpo):
    linhas, vistas = [], []
    for i, tr in enumerate(re.findall(r"<tr>(.*?)</tr>", corpo, re.S)):
        tag = "th" if i == 0 else "td"
        celulas = re.findall(rf"<{tag}>(.*?)</{tag}>", tr, re.S)
        linha = [[html.unescape(t) for t in c.split("<br>")] for c in celulas]
        for c in linha:
            vazia = c == [""]          # celula vazia = um unico paragrafo vazio
            if not vazia and any(("\n" in t) or _OUTRA_TAG.search(t) or t != t.strip() or t == "" for t in c):
                raise Irreversivel("celula de tabela com quebra, tag ou espaco nas pontas")
            _so_entidades_do_construtor("".join(esc(t) for t in c))
        vistas.append("<tr>" + "".join(f"<{tag}>" + "<br>".join(esc(t) for t in c) + f"</{tag}>" for c in linha) + "</tr>")
        linhas.append(linha)
    if "".join(vistas) != corpo:
        raise Irreversivel("tabela com atributo (colspan/rowspan) ou estrutura fora do padrao")
    if not linhas or any(len(ln) != len(linhas[0]) for ln in linhas):
        raise Irreversivel("tabela com numero de colunas diferente entre linhas")
    return linhas


def reverter_opcoes(respostas):
    opcoes, letra = [], None
    for i, a in enumerate(respostas):
        L = "ABCDE"[i]
        m = re.fullmatch(r"<div><strong>\(" + L + r"\) (.*)</strong></div>", a["text"], re.S)
        if not m or a.get("feedback", "") != "":
            raise Irreversivel(f"alternativa {L} fora do padrao: {a['text'][:60]!r}")
        _so_entidades_do_construtor(m.group(1))
        texto = html.unescape(m.group(1))
        if esc(texto) != m.group(1) or texto != texto.strip() or "\n" in texto:
            raise Irreversivel(f"texto da alternativa {L} nao reversivel")
        opcoes.append((L, texto))
        if a["correct"]:
            if letra:
                raise Irreversivel("duas alternativas corretas")
            letra = L
    if not letra or len(opcoes) < 2:
        raise Irreversivel("sem alternativa correta ou menos de duas alternativas")
    return opcoes, letra


def reverter_explicacao(h):
    tok = re.compile(r'<h4>(.*?)</h4>|<p>(.*?)</p>|<ul( class="(?:pega|certo|resumo)")?>(.*?)</ul>', re.S)
    secoes, vistos, atual = [], [], None
    for m in tok.finditer(h):
        vistos.append(m.group(0))
        if m.group(1) is not None:
            titulo = html.unescape(m.group(1))
            if esc(titulo) != m.group(1):
                raise Irreversivel("titulo de secao nao reversivel")
            nome = titulo[:-1] if titulo.endswith(":") else titulo
            atual = (nome, [])
            secoes.append(atual)
            continue
        if atual is None:
            raise Irreversivel("texto antes da primeira secao")
        if m.group(2) is not None:
            atual[1].append(("p", inline_para_segs(m.group(2))))
        else:
            classe = (m.group(3) or "").replace(' class="', "").replace('"', "") or "plano"
            itens = re.findall(r"<li>(.*?)</li>", m.group(4), re.S)
            if "".join(f"<li>{x}</li>" for x in itens) != m.group(4):
                raise Irreversivel("lista fora do padrao")
            if classe == "pega":
                marca = MARCA_PEGA
            elif classe == "certo":
                marca = MARCA_CERTO
            elif classe == "resumo":
                marca = MARCA_RESUMO if atual[0] == SECAO_RESUMO else MARCA_RESUMO_FORA
            else:
                marca = MARCA_LISTA
            for x in itens:
                atual[1].append(("li", marca, inline_para_segs(x)))
    if "\n".join(vistos) != h:
        raise Irreversivel("explicacao com trecho fora de <h4>, <p> e <ul>")
    return secoes


def carregar_prod():
    d = json.loads(PROD.read_text(encoding="utf-8"))
    exames = {(e["edition"], e["number"]): e for e in d["exams"]}
    topicos = {t["id"]: t for t in d["topics"]}
    copias = {}
    for c in d["copies"]:
        copias.setdefault(c["exam_question_id"], []).append(c)
    return exames, topicos, copias


def questao_real(prod, edicao, numero):
    exames, topicos, copias = prod
    e = exames[(edicao, numero)]
    t = topicos[e["topic_id"]]
    fonte = [c for c in copias[e["id"]] if c["page_id"] == t["source_page_id"]]
    if len(fonte) != 1:
        raise Irreversivel(f"{edicao} Q{numero}: {len(fonte)} copias na pagina-fonte do tema")
    c = fonte[0]
    if c["media_url"]:
        raise Irreversivel(f"{edicao} Q{numero}: questao com imagem")
    opcoes, letra = reverter_opcoes(c["answers"])
    partes = [t["area"]] if t["area"] else []
    partes += [t["spec"], t["name"]]
    if e["annulled"]:
        gabarito = "Gabarito: quest\u00e3o anulada pelo Inep \u2014 alternativa utilizada internamente para cadastro: (" + letra + ")"
    else:
        gabarito = "Gabarito: (" + letra + ")"
    q = {
        "heading": f"Revalida {edicao}{SEP}Quest\u00e3o {numero}",
        "classificacao": SEP.join(partes),
        "caderno": None,
        "secundarios": None,
        "enunciado": reverter_enunciado(c["question"], numero, edicao, e["annulled"]),
        "opcoes": [f"({L}) {txt}" for L, txt in opcoes],
        "gabarito": gabarito,
        "secoes": reverter_explicacao(c["explanation_html"]),
    }
    # secao interna opcional no fim da questao (depois do Resumo-chave): ignorada na importacao, nunca publicada
    q["secoes"].append((SECAO_REFERENCIAS, [("p", [("nota", NOTA_REFERENCIAS_EXEMPLO)])]))
    if e["booklet"]:
        m = re.fullmatch(r"Caderno (\d+)", e["booklet"])
        if not m:
            raise Irreversivel("caderno fora do padrao: " + e["booklet"])
        q["caderno"] = "Caderno: " + m.group(1)
    if e["secondary"]:
        q["secundarios"] = "Temas secund\u00e1rios: " + "; ".join(topicos[s]["name"] for s in e["secondary"])
    q["_meta"] = {"edicao": edicao, "numero": numero, "pagina": c["page_slug"], "copia": c["id"], "anulada": e["annulled"],
                  "tabela": any(k == "tabela" for k, _ in q["enunciado"])}
    return q


def exemplo(titulo, rodape, nota, questoes, prod):
    doc = novo_documento(rodape, TITULO_DOC + " (" + titulo + ")")
    abertura(doc, [nota])
    escolhidas = [questao_real(prod, ed, n) for ed, n in questoes]
    for i, q in enumerate(escolhidas):
        escrever_questao(doc, q, primeira=(i == 0))
    return doc, escolhidas


NOTA_EXEMPLO_FIM = ("Conte\u00fado atual da plataforma em 10/12/2026. Ao importar este arquivo, o resultado esperado \u00e9 "
                    "\u201cExistente sem altera\u00e7\u00f5es\u201d.")


def exemplo_individual(prod):
    return exemplo(
        "exemplo individual", "exemplo individual",
        "Exemplo preenchido, uma quest\u00e3o real: Revalida 2020, quest\u00e3o 59 (DPOC), com a linha de caderno. " + NOTA_EXEMPLO_FIM,
        [("2020", 59)], prod)


def exemplo_lote(prod):
    return exemplo(
        "exemplo em lote", "exemplo em lote",
        "Exemplo preenchido, tr\u00eas quest\u00f5es reais em sequ\u00eancia: 2024.1 quest\u00e3o 20 (tabela no enunciado), 2020 quest\u00e3o 18 "
        "(anulada, com caderno e tema secund\u00e1rio) e 2025.1 quest\u00e3o 26 (DPOC). " + NOTA_EXEMPLO_FIM,
        [("2024.1", 20), ("2020", 18), ("2025.1", 26)], prod)


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
#  Guia
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
def item(doc, texto, marca="\u2022"):
    p = par(doc, "Corpo", [("t", marca + "  " + texto)])
    p.paragraph_format.left_indent = Twips(284)
    p.paragraph_format.first_line_indent = Twips(-284)
    return p


def item_marca(doc, marca, texto):
    """Linha do guia que mostra uma das marcas, com a mesma aparencia dos documentos dela."""
    p = par_marca(doc, marca, texto)
    p.paragraph_format.left_indent = Twips(284)
    return p


def guia():
    doc = novo_documento("guia de preenchimento", "Guia de preenchimento \u2014 quest\u00f5es oficiais do Revalida")
    par(doc, "Title", "Guia de preenchimento das quest\u00f5es oficiais do Revalida")
    par(doc, "Chamada", VERSAO_LINHA)

    par(doc, "Secao", "Para que serve")
    par(doc, "Corpo", "Este guia explica como preencher os arquivos Word usados para importar as quest\u00f5es oficiais do Revalida para a "
                      "plataforma. A importa\u00e7\u00e3o l\u00ea o arquivo, compara cada quest\u00e3o com o que j\u00e1 est\u00e1 cadastrado e prepara "
                      "rascunhos de p\u00e1gina. Ela n\u00e3o publica nada.")
    par(doc, "Corpo", "Os modelos seguem os documentos que a equipe j\u00e1 usava, com os mesmos estilos: T\u00edtulo 1, Categoria, Corpo, "
                      "Opcao, Resposta, Secao e Anotacao. Use os estilos dos modelos; se um bloco vier em outro estilo, a plataforma ainda tenta "
                      "reconhec\u00ea-lo pelo texto, mas o resultado \u00e9 menos seguro.")

    par(doc, "Secao", "Arquivos desta tela")
    item(doc, "modelo-questoes-oficiais-individual-v2.docx: modelo em branco para uma quest\u00e3o.")
    item(doc, "modelo-questoes-oficiais-lote-v2.docx: modelo em branco que mostra tr\u00eas quest\u00f5es em sequ\u00eancia.")
    item(doc, "exemplo-questoes-oficiais-individual-v2.docx: uma quest\u00e3o real j\u00e1 publicada, preenchida (Revalida 2020, quest\u00e3o 59).")
    item(doc, "exemplo-questoes-oficiais-lote-v2.docx: tr\u00eas quest\u00f5es reais j\u00e1 publicadas, preenchidas (uma com tabela no enunciado, "
              "uma anulada e a quest\u00e3o 26 de 2025.1).")
    item(doc, "guia-questoes-oficiais-v2.docx: este guia.")
    item(doc, "Lista de \u00e1reas, especialidades e temas: pode ser baixada na mesma tela e traz os nomes exatamente como a plataforma os usa.")
    par(doc, "Corpo", "A \u00fanica diferen\u00e7a entre importa\u00e7\u00e3o individual e em lote \u00e9 o n\u00famero de quest\u00f5es. Um arquivo em lote \u00e9 uma "
                      "sequ\u00eancia de quest\u00f5es no mesmo formato, uma depois da outra, sem t\u00edtulo geral nem \u00edndice.")

    par(doc, "Secao", "Vers\u00e3o do modelo")
    par(doc, "Corpo", "A vers\u00e3o est\u00e1 na segunda linha de todos os modelos: \u201c" + VERSAO_LINHA + "\u201d. A plataforma l\u00ea essa "
                      "linha para saber qual formato esperar; mantenha-a no in\u00edcio do arquivo. Para ver a vers\u00e3o de um arquivo, leia essa linha. "
                      "Os nomes dos arquivos desta tela tamb\u00e9m terminam em v2.")
    par(doc, "Corpo", "A vers\u00e3o atual \u00e9 a 2. Os arquivos feitos com a vers\u00e3o 1, e os documentos no formato anterior que a equipe j\u00e1 usava "
                      "(sem a linha de vers\u00e3o), continuam sendo reconhecidos. Quando o formato mudar de novo, a vers\u00e3o aumenta e esta tela passa a "
                      "oferecer os modelos e o guia novos. As vers\u00f5es mais antigas continuam sendo reconhecidas sempre que isso for tecnicamente "
                      "poss\u00edvel, e a tela informa qual vers\u00e3o cada arquivo usa.")

    par(doc, "Secao", "Como preencher cada quest\u00e3o")
    par(doc, "Corpo", "Cada quest\u00e3o \u00e9 um bloco de linhas, nesta ordem. O estilo de cada linha est\u00e1 entre par\u00eanteses.")
    linhas = [
        ["Campo", "Obrigat\u00f3rio?", "Como escrever", "Exemplo"],
        ["T\u00edtulo (T\u00edtulo 1)", "Obrigat\u00f3rio",
         ["\u201cRevalida\u201d, a edi\u00e7\u00e3o, o sinal \u00b7 e \u201cQuest\u00e3o\u201d com o n\u00famero. A edi\u00e7\u00e3o \u00e9 o ano, com .1 ou .2 "
          "quando a prova teve dois semestres.",
          "O n\u00famero \u00e9 o n\u00famero original da quest\u00e3o na prova oficial. O n\u00famero precisa existir na edi\u00e7\u00e3o: nas edi\u00e7\u00f5es j\u00e1 cadastradas, "
          "de 1 a 100; uma edi\u00e7\u00e3o nova s\u00f3 \u00e9 aceita depois da \u00faltima edi\u00e7\u00e3o cadastrada, tamb\u00e9m de 1 a 100."],
         "Revalida 2025.1 \u00b7 Quest\u00e3o 76"],
        ["Classifica\u00e7\u00e3o (Categoria)", "Obrigat\u00f3ria para quest\u00e3o que ainda n\u00e3o existe na plataforma. Para quest\u00e3o que j\u00e1 existe, "
         "\u00e9 s\u00f3 comparada com o cadastro e nunca o altera.",
         "\u00c1rea \u00b7 Especialidade \u00b7 Tema, quando a especialidade pertence a uma \u00e1rea; sen\u00e3o, Especialidade \u00b7 Tema. "
         "Copie os nomes da lista de \u00e1reas, especialidades e temas desta tela.",
         ["Cl\u00ednica M\u00e9dica \u00b7 Pneumologia \u00b7 DPOC", "Pediatria \u00b7 Desnutri\u00e7\u00e3o e Obesidade na Inf\u00e2ncia"]],
        ["Caderno (Categoria)", "Opcional",
         ["S\u00f3 quando a prova tem caderno. Se n\u00e3o tem, n\u00e3o escreva a linha.",
          "A numera\u00e7\u00e3o cadastrada \u00e9 a do Caderno 1. Um documento numerado por outro caderno fica em Erro de identifica\u00e7\u00e3o.",
          "A plataforma tamb\u00e9m compara o enunciado do documento com o da quest\u00e3o cadastrada: se forem quest\u00f5es diferentes, a quest\u00e3o fica em "
          "Erro de identifica\u00e7\u00e3o, com a indica\u00e7\u00e3o da quest\u00e3o cadastrada correspondente, quando encontrada. Nenhum cadastro novo \u00e9 criado "
          "para uma quest\u00e3o que j\u00e1 existe."],
         "Caderno: 1"],
        ["Temas secund\u00e1rios (Categoria)", "Opcional", "Nomes de temas, separados por ponto e v\u00edrgula.",
         "Temas secund\u00e1rios: Queimadura Qu\u00edmica Ocular"],
        ["Enunciado (Corpo)", "Obrigat\u00f3rio",
         "Um par\u00e1grafo para cada par\u00e1grafo do enunciado. Tabelas e imagens ficam entre os par\u00e1grafos, na ordem em que devem aparecer. "
         "Quebra de linha dentro do par\u00e1grafo (Shift + Enter) \u00e9 mantida.",
         "Uma mulher com 64 anos de idade \u00e9 encaminhada para investiga\u00e7\u00e3o diagn\u00f3stica\u2026"],
        ["Alternativas (Opcao)", "Obrigat\u00f3rio",
         "Uma por par\u00e1grafo: a letra entre par\u00eanteses, um espa\u00e7o e o texto. No m\u00ednimo duas, em ordem: (A), (B), (C), (D); a (E) \u00e9 aceita.",
         "(B) Doen\u00e7a pulmonar obstrutiva cr\u00f4nica."],
        ["Gabarito (Resposta)", "Obrigat\u00f3rio",
         "\u201cGabarito:\u201d e a letra entre par\u00eanteses. Quest\u00e3o anulada: \u201cGabarito: quest\u00e3o anulada pelo Inep \u2014 alternativa "
         "utilizada internamente para cadastro:\u201d e a letra, que n\u00e3o \u00e9 um gabarito oficial. A primeira letra entre "
         "par\u00eanteses da linha \u00e9 a usada no cadastro. A forma anterior, \u201cresposta para cadastro:\u201d, continua aceita.",
         ["Gabarito: (B)", "Gabarito: quest\u00e3o anulada pelo Inep \u2014 alternativa utilizada internamente para cadastro: (C)"]],
        ["Coment\u00e1rio (Secao e Anotacao)", "Obrigat\u00f3rio",
         "Um par\u00e1grafo Secao com o t\u00edtulo \u201cComent\u00e1rio\u201d e, abaixo, um par\u00e1grafo Anotacao para cada par\u00e1grafo do coment\u00e1rio. "
         "Negrito, it\u00e1lico, sublinhado, sobrescrito e subscrito s\u00e3o mantidos.",
         "Coment\u00e1rio"],
        ["An\u00e1lise das alternativas incorretas", "Opcional",
         "Secao com o t\u00edtulo e, abaixo, uma linha Anotacao para cada alternativa incorreta, come\u00e7ando por (letra) Incorreta.",
         "(A) Incorreta. FSH n\u00e3o exclui gesta\u00e7\u00e3o nem \u00e9 o exame priorit\u00e1rio nesse cen\u00e1rio."],
        ["PEGA REVALIDA", "Opcional",
         "Secao com o t\u00edtulo e, abaixo, linhas que come\u00e7am por " + MARCA_PEGA + " (erro comum) ou " + MARCA_CERTO + " (ponto correto), "
         "seguida de dois espa\u00e7os e o texto.",
         [MARCA_PEGA + "  Negar rela\u00e7\u00e3o sexual n\u00e3o exclui gesta\u00e7\u00e3o.", MARCA_CERTO + "  Sangramento intenso aos 14 anos exige investigar gesta\u00e7\u00e3o."]],
        ["Resumo-chave", "Opcional",
         "Secao com o t\u00edtulo e, abaixo, uma linha que come\u00e7a por " + MARCA_RESUMO + " e dois espa\u00e7os para cada ideia.",
         MARCA_RESUMO + "  Em adolescente com sangramento uterino, o resultado do beta-hCG orienta a investiga\u00e7\u00e3o seguinte."],
        ["Refer\u00eancias e informa\u00e7\u00f5es internas", "Opcional; nunca publicado",
         "Secao com o t\u00edtulo (por exemplo, Refer\u00eancias) e, abaixo, as refer\u00eancias ou notas internas. Tudo \u00e9 ignorado at\u00e9 o pr\u00f3ximo t\u00edtulo "
         "de se\u00e7\u00e3o ou a pr\u00f3xima quest\u00e3o.",
         "Refer\u00eancias"],
        ["Hist\u00f3rico", "Opcional; nunca publicado",
         "Linha que come\u00e7a por \u201cHist\u00f3rico\u201d (usada nos documentos antigos). \u00c9 mostrada s\u00f3 como informa\u00e7\u00e3o e nunca \u00e9 publicada.",
         "Hist\u00f3rico: gabarito preliminar do Inep (A)."],
    ]
    # a tabela usa o cabecalho em negrito como nos documentos dela (o guia nao e importado)
    tabela(doc, linhas, larguras=[1500, 1900, 3524, 2600], negrito_cabecalho=True, tam=8.5, nao_dividir_linhas=True)

    par(doc, "Secao", "T\u00edtulos de se\u00e7\u00e3o e marcas")
    par(doc, "Corpo", "Escreva os t\u00edtulos de se\u00e7\u00e3o como a plataforma os mostra, sem os dois-pontos finais: Coment\u00e1rio; An\u00e1lise das "
                      "alternativas incorretas; An\u00e1lise das demais alternativas; An\u00e1lise das alternativas; PEGA REVALIDA; Resumo-chave. A "
                      "plataforma reconhece tamb\u00e9m outros t\u00edtulos j\u00e1 publicados em quest\u00f5es oficiais, como \u201cRaciocínio do caso\u201d, "
                      "\u201cConduta adequada\u201d e \u201cSeguimento adequado\u201d. Um t\u00edtulo desconhecido \u00e9 apontado naquela quest\u00e3o, que fica em "
                      "\u201cPrecisa de confer\u00eancia\u201d; nada \u00e9 descartado em sil\u00eancio.")
    par(doc, "Corpo", "As tr\u00eas marcas t\u00eam fun\u00e7\u00e3o fixa:")
    item_marca(doc, MARCA_PEGA, "abre uma linha de erro comum, na se\u00e7\u00e3o PEGA REVALIDA.")
    item_marca(doc, MARCA_CERTO, "abre uma linha de ponto correto, na se\u00e7\u00e3o PEGA REVALIDA.")
    item_marca(doc, MARCA_RESUMO, "abre cada linha do Resumo-chave. Em qualquer outra se\u00e7\u00e3o, use " + MARCA_LISTA + " para uma lista simples.")
    par(doc, "Corpo", "Digite a marca e dois espa\u00e7os antes do texto. N\u00e3o use a numera\u00e7\u00e3o nem os marcadores autom\u00e1ticos do Word: "
                      "digite a marca como texto. Um par\u00e1grafo de lista autom\u00e1tica, sem a marca digitada, fica marcado como \u201cPrecisa de confer\u00eancia\u201d.")

    par(doc, "Secao", "Refer\u00eancias e informa\u00e7\u00f5es internas")
    item(doc, "As refer\u00eancias bibliogr\u00e1ficas usadas para escrever, atualizar e auditar os conte\u00fados servem s\u00f3 para controle interno e "
              "valida\u00e7\u00e3o cient\u00edfica. A importa\u00e7\u00e3o as ignora.")
    item(doc, "Elas podem ficar nos arquivos Word. N\u00e3o \u00e9 preciso apag\u00e1-las antes de importar.")
    item(doc, "A plataforma nunca cria um campo nem uma se\u00e7\u00e3o de refer\u00eancias para os alunos.")
    item(doc, "Relat\u00f3rios de auditoria, observa\u00e7\u00f5es administrativas, hist\u00f3ricos de corre\u00e7\u00e3o e outras informa\u00e7\u00f5es internas "
              "tamb\u00e9m nunca s\u00e3o publicados.")
    item(doc, "Quando essas se\u00e7\u00f5es s\u00e3o identificadas pelo t\u00edtulo, a presen\u00e7a delas nunca impede a importa\u00e7\u00e3o.")
    item(doc, "Como identificar: um par\u00e1grafo que tem s\u00f3 o t\u00edtulo, no estilo Secao ou em texto comum. Exemplos de t\u00edtulo: "
              "Refer\u00eancias; Refer\u00eancias bibliogr\u00e1ficas; Bibliografia; Fontes consultadas; Relat\u00f3rio de auditoria; Auditoria; "
              "Observa\u00e7\u00f5es administrativas; Observa\u00e7\u00f5es internas; Notas internas; Informa\u00e7\u00f5es internas; "
              "Hist\u00f3rico de corre\u00e7\u00f5es; Hist\u00f3rico de altera\u00e7\u00f5es. Tudo o que vem abaixo desse t\u00edtulo, at\u00e9 o pr\u00f3ximo "
              "t\u00edtulo de se\u00e7\u00e3o do coment\u00e1rio (Coment\u00e1rio, An\u00e1lise das alternativas incorretas, PEGA REVALIDA, Resumo-chave...) "
              "ou at\u00e9 a pr\u00f3xima quest\u00e3o, \u00e9 ignorado e aparece na pr\u00e9via como \u201cn\u00e3o publicado\u201d. A linha "
              "\u201cHist\u00f3rico:\u201d continua funcionando como antes.")
    item(doc, "Men\u00e7\u00f5es a protocolos, manuais e diretrizes que fazem parte da explica\u00e7\u00e3o para o aluno, como "
              "\u201cConforme o GOLD 2027\u201d ou \u201cSegundo o Minist\u00e9rio da Sa\u00fade\u201d, s\u00e3o texto comum e s\u00e3o publicadas normalmente.")
    item(doc, "A mesma regra vai valer para a importa\u00e7\u00e3o individual e em lote de todos os recursos do Revalida do MedHelpSpace, "
              "inclusive o MedHelp 60D, \u00e0 medida que cada recurso for inclu\u00eddo na importa\u00e7\u00e3o.")

    par(doc, "Secao", "Texto, tabelas e imagens")
    item(doc, "O texto \u00e9 importado palavra por palavra. A plataforma n\u00e3o reescreve, n\u00e3o resume nem corrige nada: o que est\u00e1 no arquivo "
              "\u00e9 o que vai para o rascunho.")
    item(doc, "Negrito, it\u00e1lico, sublinhado, sobrescrito e subscrito s\u00e3o reproduzidos no enunciado, nas alternativas, na tabela do "
              "enunciado e no coment\u00e1rio.")
    item(doc, "Uma exce\u00e7\u00e3o: negrito em s\u00f3 uma parte de uma alternativa n\u00e3o pode ser mostrado, porque as alternativas j\u00e1 aparecem "
              "inteiras em negrito. Nesse caso a quest\u00e3o fica em \u201cPrecisa de confer\u00eancia\u201d, a tela mostra o trecho exato e o bloco "
              "Alternativas n\u00e3o pode ser importado at\u00e9 o arquivo Word ser corrigido.")
    item(doc, "Equa\u00e7\u00f5es, gr\u00e1ficos, caixas de texto, SmartArt, formas, objetos incorporados e notas de rodap\u00e9 n\u00e3o s\u00e3o lidos: a quest\u00e3o "
              "fica em \u201cPrecisa de confer\u00eancia\u201d e n\u00e3o pode ser importada at\u00e9 ser corrigida. Troque esses itens por texto ou por "
              "uma imagem simples. Escreva f\u00f3rmulas como texto simples.")
    item(doc, "C\u00e9lulas mescladas em tabela, hiperlinks, campos do Word e numera\u00e7\u00e3o ou marcadores autom\u00e1ticos do Word tamb\u00e9m deixam a "
              "quest\u00e3o em \u201cPrecisa de confer\u00eancia\u201d. O bloco afetado n\u00e3o pode ser importado at\u00e9 a corre\u00e7\u00e3o, ou at\u00e9 que esse "
              "bloco seja desmarcado, o que mant\u00e9m a vers\u00e3o publicada dele.")
    item(doc, "O sistema nunca adapta o conte\u00fado automaticamente.")
    item(doc, "Tabelas s\u00f3 no enunciado. A primeira linha \u00e9 o cabe\u00e7alho. Se uma c\u00e9lula tem mais de um par\u00e1grafo, eles viram linhas "
              "separadas dentro da c\u00e9lula; linhas totalmente vazias s\u00e3o descartadas. N\u00e3o use c\u00e9lulas mescladas. Tabela no coment\u00e1rio "
              "deixa a quest\u00e3o em \u201cPrecisa de confer\u00eancia\u201d.")
    item(doc, "At\u00e9 10 imagens no enunciado, cada uma em par\u00e1grafo pr\u00f3prio, na ordem e na posi\u00e7\u00e3o em que devem aparecer; "
              "uma imagem sozinha aparece acima do texto, como nas quest\u00f5es j\u00e1 publicadas. Imagem nova ou diferente da publicada fica "
              "no armazenamento protegido at\u00e9 a publica\u00e7\u00e3o; a imagem anterior continua na vers\u00e3o anterior da p\u00e1gina. "
              "Imagem publicada que falta no documento \u00e9 mantida e o bloco fica sinalizado para confer\u00eancia.")
    item(doc, "Aceite ou rejeite todas as altera\u00e7\u00f5es rastreadas do Word antes de enviar (aba Revis\u00e3o, Aceitar todas as altera\u00e7\u00f5es "
              "ou Rejeitar todas). Um arquivo com revis\u00f5es pendentes \u00e9 recusado inteiro.")

    par(doc, "Secao", "Como a plataforma identifica a quest\u00e3o")
    par(doc, "Corpo", "Cada quest\u00e3o \u00e9 identificada pela edi\u00e7\u00e3o, pelo n\u00famero e pelo caderno (quando houver). A ordem das quest\u00f5es no "
                      "arquivo n\u00e3o importa. Duas quest\u00f5es com a mesma edi\u00e7\u00e3o e o mesmo n\u00famero no mesmo arquivo n\u00e3o s\u00e3o aceitas. "
                      "A numera\u00e7\u00e3o cadastrada \u00e9 a do Caderno 1; veja a linha \u201cCaderno\u201d da tabela de campos.")

    par(doc, "Secao", "O que cada resultado significa").paragraph_format.keep_with_next = True
    status = [
        ["Resultado", "Significado"],
        ["Novo", "A quest\u00e3o ainda n\u00e3o existe na plataforma e vai virar rascunho. Por isso a linha de classifica\u00e7\u00e3o \u00e9 obrigat\u00f3ria."],
        ["Existente com altera\u00e7\u00f5es", "A quest\u00e3o j\u00e1 existe e o texto do arquivo \u00e9 diferente do cadastrado. A pr\u00e9via mostra o que mudou para voc\u00ea conferir."],
        ["Existente sem altera\u00e7\u00f5es", "O arquivo \u00e9 igual ao que est\u00e1 cadastrado. N\u00e3o h\u00e1 nada a fazer."],
        ["Precisa de confer\u00eancia", "Todos os outros problemas. A quest\u00e3o foi lida, mas h\u00e1 algo que uma pessoa precisa resolver: conte\u00fado, "
                                       "formata\u00e7\u00e3o, alternativas ausentes ou insuficientes, alternativas fora de ordem, linha de gabarito ou letra do "
                                       "gabarito ausente ou inv\u00e1lida, imagens, tabelas, classifica\u00e7\u00e3o, elementos internos ou ileg\u00edveis e qualquer outra "
                                       "coisa que precise de uma interven\u00e7\u00e3o administrativa."],
        ["Erro de identifica\u00e7\u00e3o", "S\u00f3 problemas para identificar a quest\u00e3o: a edi\u00e7\u00e3o, o n\u00famero original (inclusive um n\u00famero que n\u00e3o "
                                       "existe naquela edi\u00e7\u00e3o), o caderno ou a correspond\u00eancia com a quest\u00e3o cadastrada, e a mesma quest\u00e3o repetida "
                                       "no arquivo. Ela n\u00e3o \u00e9 importada at\u00e9 o arquivo ser corrigido."],
    ]
    tabela(doc, status, larguras=[2300, 7224], negrito_cabecalho=True, tam=8.5, nao_dividir_linhas=True, manter_junta=True)
    par(doc, "Corpo", "Em qualquer das duas situa\u00e7\u00f5es, uma quest\u00e3o com informa\u00e7\u00e3o obrigat\u00f3ria ausente, inv\u00e1lida ou incompleta "
                      "(enunciado, alternativas, gabarito) n\u00e3o pode ser importada nem publicada.")

    par(doc, "Secao", "Blocos que podem ser atualizados")
    par(doc, "Corpo", "Na tela de an\u00e1lise, cada quest\u00e3o mostra seis blocos que podem ser marcados separadamente: Enunciado e imagem; "
                      "Alternativas e gabarito; Coment\u00e1rio; An\u00e1lise das alternativas incorretas; PEGA REVALIDA; Resumo-chave. "
                      "S\u00f3 os blocos marcados s\u00e3o atualizados; os outros ficam exatamente como est\u00e3o publicados.")
    par(doc, "Corpo", "Exemplo: marque s\u00f3 o Resumo-chave para atualizar apenas o Resumo-chave.")
    par(doc, "Corpo", "Um bloco que est\u00e1 publicado e n\u00e3o est\u00e1 no documento nunca \u00e9 removido: o bloco publicado \u00e9 mantido e a tela mostra "
                      "a diferen\u00e7a (\u201cO bloco X est\u00e1 publicado e n\u00e3o est\u00e1 no documento: foi mantido\u201d). Um bloco publicado s\u00f3 \u00e9 "
                      "removido no editor de p\u00e1ginas, nunca por uma importa\u00e7\u00e3o.")

    par(doc, "Secao", "Gabarito e quest\u00f5es anuladas")
    item(doc, "As regras da Etapa 3 da pr\u00e9via valem por inteiro: uma mudan\u00e7a de gabarito ou uma anula\u00e7\u00e3o s\u00f3 \u00e9 publicada pelo editor de "
              "p\u00e1ginas, com o motivo obrigat\u00f3rio, no mesmo registro.")
    item(doc, "Numa quest\u00e3o anulada, a importa\u00e7\u00e3o mant\u00e9m a marca \u201cAnulada\u201d no t\u00edtulo da quest\u00e3o e a alternativa utilizada "
              "internamente para cadastro, que n\u00e3o \u00e9 um gabarito oficial. A forma como a anula\u00e7\u00e3o \u00e9 mostrada ao aluno segue as regras da Etapa 3 da pr\u00e9via; a importa\u00e7\u00e3o n\u00e3o a muda.")
    item(doc, "A importa\u00e7\u00e3o de um documento mais antigo nunca desfaz uma anula\u00e7\u00e3o nem uma retifica\u00e7\u00e3o oficial j\u00e1 registrada. Um "
              "documento que traz de volta o gabarito anterior, ou que tira a anula\u00e7\u00e3o, deixa a quest\u00e3o em \u201cPrecisa de confer\u00eancia\u201d e o "
              "bloco Alternativas e gabarito n\u00e3o pode ser importado. Se a mudan\u00e7a for mesmo desejada, ela \u00e9 feita no editor de p\u00e1ginas.")
    item(doc, "Quando a mesma quest\u00e3o aparece em mais de uma p\u00e1gina, todas as c\u00f3pias s\u00e3o atualizadas juntas. Se uma dessas p\u00e1ginas tem "
              "um rascunho em andamento, a quest\u00e3o espera at\u00e9 essa p\u00e1gina ficar livre, para que nenhuma c\u00f3pia fique diferente das outras.")

    par(doc, "Secao", "Documentos antigos")
    par(doc, "Corpo", "Continuam aceitos, sem precisar reformatar: o documento de 183 quest\u00f5es de 28/11, o documento das tr\u00eas quest\u00f5es de 2020 e o "
                      "documento DPOC (quest\u00e3o 59 de 2020 e quest\u00e3o 26 de 2025.1). Neles o gabarito pode vir como \u201cGabarito preliminar do Inep: "
                      "(B) \u2026\u201d, as alternativas como \u201cA)  texto\u201d e as marcas podem ser \u2715 e \u2713, lidas como " + MARCA_PEGA + " e "
                      + MARCA_CERTO + ". P\u00e1ginas finais de fontes ou cr\u00e9ditos s\u00e3o ignoradas e aparecem na pr\u00e9via como bloco ignorado.")

    par(doc, "Secao", "Publicar s\u00f3 algumas quest\u00f5es")
    item(doc, "As quest\u00f5es de uma mesma p\u00e1gina dividem o rascunho dessa p\u00e1gina. Antes de publicar, a confirma\u00e7\u00e3o lista todas as "
              "quest\u00f5es que ser\u00e3o publicadas.")
    item(doc, "Uma quest\u00e3o que ainda n\u00e3o deve ser publicada pode ser retirada do rascunho (\u201cRetirar do rascunho\u201d). O rascunho "
              "fica s\u00f3 com as outras, a quest\u00e3o retirada continua exatamente como est\u00e1 publicada e a importa\u00e7\u00e3o dela fica "
              "registrada, para poder ser importada de novo mais tarde, a partir do mesmo arquivo.")
    item(doc, "Nada \u00e9 publicado sem a confirma\u00e7\u00e3o expl\u00edcita.")

    par(doc, "Secao", "Antes de enviar")
    for t in [
        "Aceitei ou rejeitei todas as revis\u00f5es do Word.",
        "Todo t\u00edtulo tem edi\u00e7\u00e3o e n\u00famero.",
        "Cada quest\u00e3o tem pelo menos duas alternativas, em ordem, e uma linha de gabarito com a letra.",
        "As marcas est\u00e3o digitadas, sem lista autom\u00e1tica do Word.",
        "Tabela s\u00f3 no enunciado; no m\u00e1ximo 10 imagens no enunciado, em par\u00e1grafo pr\u00f3prio.",
        "Apaguei os textos entre colchetes e as linhas marcadas com [opcional] que n\u00e3o uso.",
    ]:
        item(doc, t, marca="\u2022")
    return doc


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
def main():
    SAIDA.mkdir(parents=True, exist_ok=True)
    prod = carregar_prod()
    saidas = []

    def gravar(nome, doc):
        caminho = SAIDA / nome
        doc.save(str(caminho))
        saidas.append(caminho)

    gravar("modelo-questoes-oficiais-individual-v2.docx", modelo_individual())
    gravar("modelo-questoes-oficiais-lote-v2.docx", modelo_lote())
    doc, escolhidas = exemplo_individual(prod)
    gravar("exemplo-questoes-oficiais-individual-v2.docx", doc)
    doc2, escolhidas2 = exemplo_lote(prod)
    gravar("exemplo-questoes-oficiais-lote-v2.docx", doc2)
    gravar("guia-questoes-oficiais-v2.docx", guia())

    for q in escolhidas + escolhidas2:
        m = q["_meta"]
        print(f"exemplo: {m['edicao']} Q{m['numero']}  pagina={m['pagina']}  copia={m['copia']}  anulada={m['anulada']}  tabela={m['tabela']}")
    for c in saidas:
        print(f"{c.stat().st_size:>8} bytes  {c}")


if __name__ == "__main__":
    main()
