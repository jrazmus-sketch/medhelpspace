#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
Gera os documentos Word da importacao de LICOES (Modelo MHS-LI, versao 1): Resumos, Revalida Up, Formula MedHelp,
paginas de texto do MedHelp 60D e MedVoice. Para cada recurso:

  modelo-<recurso>-individual-v1.docx    modelo em branco, uma licao
  modelo-<recurso>-lote-v1.docx          modelo em branco, tres licoes em sequencia
  exemplo-<recurso>-individual-v1.docx   conteudo real da plataforma (uma licao)
  exemplo-<recurso>-lote-v1.docx         conteudo real da plataforma (tres licoes)
  guia-<recurso>-v1.docx                 guia de preenchimento

Entrada: um JSON gerado por app/scripts/importacao/exportar-licoes.ts a partir do banco de TESTE (copia da producao):
  {"resource": "resumos", "versao": 1, "individual": <licao>, "lote": [<licao>, <licao>, <licao>]}
  licao = {"title", "classification" (linha "Area · Especialidade · Tema" ou null), "pageName", "audioFile",
           "blocks" (o modelo de lib/import/licoes/modelo.ts), "images": {"<src>": "<arquivo local>"}}

Modo corpus (teste de fidelidade, nao entregue): --corpus corpus.json --out arquivo.docx escreve TODAS as licoes
do JSON ({"resource", "lessons": [...]}) em um unico documento em lote, sem instrucoes.

Base: o mesmo documento da Karina usado no Modelo MHS-QO (estilos Title, Heading 1-4, Categoria, Corpo, Secao, Chamada,
Pequeno, Quote, List Bullet / List Number). O corpo e apagado e o pacote limpo, como no gerador das questoes.

Uso (sem -I; python-docx esta no site-packages do usuario):
  python -P scripts/importacao/gerar-modelos-licoes.py exemplos.json [pasta-de-saida]
  python -P scripts/importacao/gerar-modelos-licoes.py --corpus corpus.json --out arquivo.docx
Nao acessa banco de dados nem rede.
"""
import copy
import datetime
import json
import os
import sys
from pathlib import Path

from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.shared import Cm, Pt, RGBColor

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[1]
BASE = Path(os.environ.get(
    "MHS_QO_BASE",
    r"C:\Users\jrazm\claudebuilds\medhelpspace\parsed\questoes-186-2026-11-28\in\publicacao-183.docx"))

VERSAO = 1
SEP = " \u00b7 "
COR_MARCA = "7A1D91"          # roxo da marca (modo claro): o leitor le esta cor como a marca do site
COR_NOTA = RGBColor.from_string("865621")

COM_SLUG = False   # --slug (so no corpus de fidelidade): escreve a linha "Slug:" de cada licao

RECURSOS = {
    "resumos": {"rotulo": "Resumos", "arquivo": "resumos"},
    "revalida_up": {"rotulo": "Revalida Up", "arquivo": "revalida-up"},
    "formula": {"rotulo": "F\u00f3rmula MedHelp", "arquivo": "formula-medhelp"},
    "paginas_60d": {"rotulo": "P\u00e1ginas de texto do MedHelp 60D", "arquivo": "paginas-60d"},
    "medvoice": {"rotulo": "MedVoice", "arquivo": "medvoice"},
}


def linha_versao(recurso):
    return f"Modelo MHS-LI{SEP}vers\u00e3o {VERSAO}{SEP}{RECURSOS[recurso]['rotulo']}"


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
#  Documento base
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
def novo_documento(recurso, titulo):
    doc = Document(str(BASE))
    corpo = doc.element.body
    for filho in list(corpo):
        if filho.tag != qn("w:sectPr"):
            corpo.remove(filho)
    soltos = ("/image", "/customXml", "relationships/stylesWithEffects")
    for rid, rel in list(doc.part.rels.items()):
        if rel.reltype.endswith(soltos):
            doc.part.rels.pop(rid)
    pacote = doc.part.package
    for rid, rel in list(pacote.rels.items()):
        if rel.reltype.endswith("/thumbnail"):
            pacote.rels.pop(rid)
    for lang in doc.styles.element.xpath("w:docDefaults/w:rPrDefault/w:rPr/w:lang"):
        lang.set(qn("w:val"), "pt-BR")
    rod = doc.sections[0].footer.paragraphs[0]
    rod.runs[0].text = linha_versao(recurso) + "     \u00b7     "
    cp = doc.core_properties
    agora = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0, tzinfo=None)
    cp.title = titulo
    cp.author = "MedHelpSpace"
    cp.last_modified_by = ""
    cp.comments = linha_versao(recurso)
    cp.created = agora
    cp.modified = agora
    cp.revision = 1
    cp.language = "pt-BR"
    garantir_estilos(doc)
    return doc


def garantir_estilos(doc):
    estilos = doc.styles
    nomes = {s.name for s in estilos}
    if "Separador" not in nomes:
        s = estilos.add_style("Separador", WD_STYLE_TYPE.PARAGRAPH)
        s.base_style = estilos["Normal"]
        s.paragraph_format.alignment = 1
        s.font.color.rgb = RGBColor.from_string("888888")
    if "Hyperlink" not in nomes:
        h = estilos.add_style("Hyperlink", WD_STYLE_TYPE.CHARACTER)
        h.font.underline = True
        h.font.color.rgb = RGBColor.from_string("0563C1")


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
#  Lista: Word, com niveis e numeracao que recomeca em cada lista
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
def _num_do_estilo(doc, nome_estilo):
    pPr = doc.styles[nome_estilo].element.find(qn("w:pPr"))
    numPr = pPr.find(qn("w:numPr"))
    return int(numPr.find(qn("w:numId")).get(qn("w:val")))


def _novo_num(doc, num_id_base, inicio=1):
    numeracao = doc.part.numbering_part.element
    abstrato = None
    for n in numeracao.findall(qn("w:num")):
        if int(n.get(qn("w:numId"))) == num_id_base:
            abstrato = n.find(qn("w:abstractNumId")).get(qn("w:val"))
    novo_id = max(int(n.get(qn("w:numId"))) for n in numeracao.findall(qn("w:num"))) + 1
    num = OxmlElement("w:num")
    num.set(qn("w:numId"), str(novo_id))
    a = OxmlElement("w:abstractNumId")
    a.set(qn("w:val"), abstrato)
    num.append(a)
    for nivel in range(3):
        o = OxmlElement("w:lvlOverride")
        o.set(qn("w:ilvl"), str(nivel))
        s = OxmlElement("w:startOverride")
        s.set(qn("w:val"), str(inicio))
        o.append(s)
        num.append(o)
    numeracao.append(num)
    return novo_id


def _numpr(p, num_id, nivel):
    pPr = p._p.get_or_add_pPr()
    numPr = OxmlElement("w:numPr")
    il = OxmlElement("w:ilvl")
    il.set(qn("w:val"), str(nivel))
    ni = OxmlElement("w:numId")
    ni.set(qn("w:val"), str(num_id))
    numPr.append(il)
    numPr.append(ni)
    pPr.append(numPr)


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
#  Modelo → Word
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
def _hex(cor):
    if cor == "brand":
        return COR_MARCA
    return cor.lstrip("#").upper()


def _run(p, texto, m):
    r = p.add_run(texto)
    if not m:
        return r
    if m.get("b"):
        r.bold = True
    if m.get("i"):
        r.italic = True
    if m.get("u"):
        r.underline = True
    if m.get("sup"):
        r.font.superscript = True
    if m.get("sub"):
        r.font.subscript = True
    if m.get("color"):
        r.font.color.rgb = RGBColor.from_string(_hex(m["color"]))
    return r


def _link(p, url, texto, m):
    rid = p.part.relate_to(url, RT.HYPERLINK, is_external=True)
    h = OxmlElement("w:hyperlink")
    h.set(qn("r:id"), rid)
    r = _run(p, texto, {k: v for k, v in (m or {}).items() if k != "href"})
    p._p.remove(r._r)
    rpr = r._r.get_or_add_rPr()
    st = OxmlElement("w:rStyle")
    st.set(qn("w:val"), "Hyperlink")
    rpr.insert(0, st)
    h.append(r._r)
    p._p.append(h)


def inlines(p, itens):
    for i in itens:
        if i.get("br"):
            p.add_run().add_break()
        elif i.get("m", {}).get("href"):
            _link(p, i["m"]["href"], i["t"], i["m"])
        else:
            _run(p, i["t"], i.get("m"))


def _lista(doc, b, nivel, num_id):
    base = "List Number" if b["ordered"] else "List Bullet"
    estilo = base if nivel == 0 else f"{base} {nivel + 1}"
    for it in b["items"]:
        p = doc.add_paragraph(style=estilo)
        _numpr(p, num_id, nivel)
        inlines(p, it["c"])
        for sub in it.get("sub", []):
            _lista(doc, sub, min(nivel + 1, 2), _num_para(doc, sub["ordered"], sub.get("start")))


def _num_para(doc, ordenada, inicio=None):
    if ordenada:
        return _novo_num(doc, _num_do_estilo(doc, "List Number"), inicio or 1)
    return _num_do_estilo(doc, "List Bullet")


def blocos(doc, bs, imagens, em_quote=False):
    for b in bs:
        k = b["k"]
        if k == "h":
            p = doc.add_paragraph(style=f"Heading {min(max(b['level'], 2), 4)}")
            inlines(p, b["c"])
        elif k == "p":
            if all("t" in i and not i["t"].strip() for i in b["c"]):
                continue  # paragrafo vazio (o espacador da Formula e posto pelo importador)
            p = doc.add_paragraph(style="Quote" if em_quote else "Corpo")
            inlines(p, b["c"])
        elif k == "list":
            _lista(doc, b, 0, _num_para(doc, b["ordered"], b.get("start")))
        elif k == "quote":
            blocos(doc, b["c"], imagens, em_quote=True)
        elif k == "hr":
            doc.add_paragraph("\u2014\u2014\u2014", style="Separador")
        elif k == "fig":
            p = doc.add_paragraph(style="Corpo")
            arquivo = imagens.get(b["src"])
            if arquivo and os.path.exists(arquivo):
                r = p.add_run()
                r.add_picture(arquivo, width=Cm(15))
                for dp in r._r.xpath(".//wp:docPr"):
                    dp.set("descr", b.get("alt", ""))
            else:
                p.add_run(f"[figura: {b.get('alt', '')}]")
        elif k == "table":
            linhas = b["rows"]
            t = doc.add_table(rows=len(linhas), cols=max(len(r) for r in linhas))
            t.style = "Table Grid" if "Table Grid" in {s.name for s in doc.styles} else None
            for ri, row in enumerate(linhas):
                for ci, cell in enumerate(row):
                    c = t.cell(ri, ci)
                    inlines(c.paragraphs[0], cell)
                    if ri == 0:
                        tcPr = c._tc.get_or_add_tcPr()
                        shd = OxmlElement("w:shd")
                        shd.set(qn("w:val"), "clear")
                        shd.set(qn("w:fill"), "DCECE8")
                        tcPr.append(shd)
        elif k == "raw":
            doc.add_paragraph(f"[HTML nao reproduzivel: {b['html'][:80]}]", style="Corpo")
        else:
            raise ValueError(k)


def licao(doc, l, recurso):
    doc.add_paragraph(l["title"], style="Heading 1")
    if l.get("classification"):
        doc.add_paragraph(l["classification"], style="Categoria")
    if l.get("pageName"):
        doc.add_paragraph(f"P\u00e1gina: {l['pageName']}", style="Categoria")
    if COM_SLUG and l.get("slug"):
        doc.add_paragraph(f"Slug: {l['slug']}", style="Categoria")
    if l.get("audioFile"):
        doc.add_paragraph(f"\u00c1udio: {l['audioFile']}", style="Categoria")
    blocos(doc, l["blocks"], l.get("images", {}))


def nota(doc, texto):
    p = doc.add_paragraph(style="Pequeno")
    r = p.add_run(texto)
    r.font.color.rgb = COR_NOTA
    return p


# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
#  Textos por recurso
# ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
ESPECIFICO = {
    "resumos": {
        "o_que": "Um Resumo: a p\u00e1gina de um tema, com as cenas do caso. O arquivo pode ter figuras (cada uma na posi\u00e7\u00e3o em que deve aparecer).",
        "estrutura": "T\u00edtulo 2 para o t\u00edtulo do resumo, T\u00edtulo 3 para cada cena, T\u00edtulo 4 para os subt\u00edtulos. Par\u00e1grafos, listas e tabelas como no Word.",
        "particular": "Figura: cole a imagem no ponto desejado e preencha o texto alternativo (clique com o bot\u00e3o direito > Editar texto alternativo). Uma figura igual \u00e0 publicada n\u00e3o muda; uma figura diferente aparece na confer\u00eancia, lado a lado.",
        "pagina": "Resumos \u2014 <Tema>",
        "exemplo_ficha": "Cl\u00ednica M\u00e9dica \u00b7 Cardiologia \u00b7 Taquiarritmias",
    },
    "revalida_up": {
        "o_que": "Um Revalida Up: a p\u00e1gina de um tema, em slides. Cada ponto do CaiuNaProva \u00e9 um bloco com seus itens e o seu PADR\u00c3O DE PROVA.",
        "estrutura": "T\u00edtulo 2 \u201cCaiuNaProva \u2013 <Tema>\u201d; T\u00edtulo 3 para cada ponto (\u2460, \u2461, ...); itens em lista; o PADR\u00c3O DE PROVA em par\u00e1grafo com o estilo Cita\u00e7\u00e3o. Os slides e o bot\u00e3o \u201cVer padr\u00e3o\u201d s\u00e3o montados pelo site; n\u00e3o escreva separadores.",
        "particular": "O r\u00f3tulo \u201cPADR\u00c3O DE PROVA:\u201d abre o par\u00e1grafo da Cita\u00e7\u00e3o; se o par\u00e1grafo come\u00e7ar com essas palavras, o importador o trata como o bloco de padr\u00e3o.",
        "pagina": "<Tema> Revalida Up",
        "exemplo_ficha": "Cl\u00ednica M\u00e9dica \u00b7 Pneumologia \u00b7 DPOC",
    },
    "formula": {
        "o_que": "Uma F\u00f3rmula MedHelp: a p\u00e1gina de um tema (Pegadinha Cl\u00e1ssica, Regrinha da Memoriza\u00e7\u00e3o, O que fazer?, Dica Extra). Esta p\u00e1gina tamb\u00e9m aparece no MedHelp 60D (completo e independente): a confer\u00eancia avisa.",
        "estrutura": "T\u00edtulo 2 com o tema; o cabe\u00e7alho (nome em roxo e negrito, linha em it\u00e1lico); cada bloco em um par\u00e1grafo, com Shift+Enter entre as linhas; \u00edcones e marcadores digitados como no site.",
        "particular": "A cor roxa da marca (7A1D91) nos t\u00edtulos de bloco \u00e9 lida como o destaque do site. A linha em branco depois do cabe\u00e7alho \u00e9 colocada pelo importador. Outras cores s\u00e3o mantidas como escritas.",
        "pagina": "<Tema> F\u00f3rmula",
        "exemplo_ficha": "Cl\u00ednica M\u00e9dica \u00b7 Cardiologia \u00b7 Crise Hipertensiva",
    },
    "paginas_60d": {
        "o_que": "Uma p\u00e1gina de texto do MedHelp 60D (a apresenta\u00e7\u00e3o, a p\u00e1gina de Revalida Up e de MemoreCards do 60D). Toda p\u00e1gina do 60D \u00e9 completa e independente: a confer\u00eancia avisa.",
        "estrutura": "T\u00edtulo 1 \u00e9 o t\u00edtulo da aula; \u201cP\u00e1gina:\u201d diz de qual p\u00e1gina ela faz parte. T\u00edtulos 2 a 4, par\u00e1grafos, listas, links e tabelas como no Word.",
        "particular": "As p\u00e1ginas do 60D que s\u00e3o Resumos, Revalida Up ou F\u00f3rmula s\u00e3o importadas pelo recurso correspondente: a p\u00e1gina \u00e9 a mesma da prepara\u00e7\u00e3o completa. A linha \u201cP\u00e1gina:\u201d \u00e9 obrigat\u00f3ria aqui.",
        "pagina": "<T\u00edtulo da p\u00e1gina do 60D>",
        "exemplo_ficha": None,
    },
    "medvoice": {
        "o_que": "Um MedVoice: o roteiro de uma grava\u00e7\u00e3o (um tema) e o seu \u00e1udio. O arquivo \u00e9 um .zip com o Word (um ou mais documentos) e os \u00e1udios .mp3, ou s\u00f3 o Word (sem trocar \u00e1udios).",
        "estrutura": "T\u00edtulo 1 = t\u00edtulo da aula (o tema da grava\u00e7\u00e3o). O roteiro vem em par\u00e1grafos; \u201cBloco N \u2013 T\u00edtulo\u201d abre cada bloco. Linhas de \u00c1udio e classifica\u00e7\u00e3o na ficha.",
        "particular": "\u00c1udio: nome do .mp3 que acompanha a li\u00e7\u00e3o (por exemplo, meningites_M.mp3). Sem essa linha, o importador pareia o documento e o \u00e1udio pelo nome (avc-isquemico-medvoice.md.docx com avc-isquemico_M.mp3). Um \u00e1udio novo vai para um endere\u00e7o novo, protegido, e s\u00f3 vira o \u00e1udio publicado na publica\u00e7\u00e3o.",
        "pagina": "<Especialidade> MedVoice",
        "exemplo_ficha": "Cl\u00ednica M\u00e9dica \u00b7 Neurologia \u00b7 Infec\u00e7\u00f5es Neurol\u00f3gicas",
    },
}

ESQUELETO = {
    "resumos": [("h", 2, "[T\u00edtulo do resumo]"), ("h", 3, "Cena 1 \u2013 [t\u00edtulo da cena]"), ("p", "[Texto da cena. Shift+Enter para mudar de linha dentro do par\u00e1grafo.]"), ("li", "[item de lista]")],
    "revalida_up": [("h", 2, "CaiuNaProva \u2013 [Tema]"), ("h", 3, "\u2460 [ponto 1]"), ("li", "[item do ponto 1, com o trecho-chave em negrito]"), ("q", "PADR\u00c3O DE PROVA: [padr\u00e3o de prova do ponto 1]"), ("h", 3, "\u2461 [ponto 2]"), ("li", "[item do ponto 2]"), ("q", "PADR\u00c3O DE PROVA: [padr\u00e3o de prova do ponto 2]")],
    "formula": [("h", 2, "[Tema]"), ("p", "[NOME DO TEMA em roxo e negrito] (Shift+Enter) [linha em it\u00e1lico: F\u00f3rmula MedHelp \u2013 Decis\u00e3o Treinada | MedHelpSpace Revalida]"), ("p", "[Pegadinha Cl\u00e1ssica em roxo] (Shift+Enter) \u274c [linha da pegadinha]"), ("p", "[Regrinha da Memoriza\u00e7\u00e3o em roxo] (Shift+Enter) \U0001f4ac [regrinha]"), ("p", "[O que fazer? \u2714 em negrito] (Shift+Enter) \U0001f7ea [caso] (Shift+Enter) \u2022 [conduta]"), ("p", "[Dica Extra em roxo] (Shift+Enter) \U0001f7e3 [dica]")],
    "paginas_60d": [("h", 2, "[T\u00edtulo da se\u00e7\u00e3o]"), ("p", "[Texto da p\u00e1gina]"), ("li", "[item de lista]")],
    "medvoice": [("p", "[MedVoice \u2013 A Cl\u00ednica Fala em negrito] (Shift+Enter) [MedHelpSpace Revalida em it\u00e1lico]"), ("p", "[Bloco 1 \u2013 Introdu\u00e7\u00e3o em negrito]"), ("p", "[Fala do bloco 1: uma linha por Shift+Enter]")],
}


def modelo(doc_recurso, lote):
    r = doc_recurso
    rot = RECURSOS[r]["rotulo"]
    doc = novo_documento(r, f"{rot} \u2014 importa\u00e7\u00e3o")
    doc.add_paragraph(f"{rot} \u2014 importa\u00e7\u00e3o", style="Title")
    doc.add_paragraph(linha_versao(r), style="Chamada")
    esp = ESPECIFICO[r]
    if lote:
        nota(doc, f"Modelo em lote: o arquivo \u00e9 uma sequ\u00eancia de li\u00e7\u00f5es no mesmo formato, uma depois da outra. Este modelo mostra tr\u00eas; copie e cole um bloco para acrescentar outras ou apague os que n\u00e3o for usar. A ordem das li\u00e7\u00f5es no arquivo n\u00e3o importa. O que vem antes do primeiro T\u00edtulo 1 n\u00e3o \u00e9 importado.")
    else:
        nota(doc, "Modelo individual: uma li\u00e7\u00e3o. O que vem antes do T\u00edtulo 1 n\u00e3o \u00e9 importado.")
    nota(doc, "Como usar: troque cada texto entre colchetes pelo conte\u00fado e apague as linhas marcadas com [opcional] que n\u00e3o se aplicam.")
    nota(doc, "O que \u00e9: " + esp["o_que"])
    nota(doc, "Estrutura: " + esp["estrutura"])
    nota(doc, "Como a li\u00e7\u00e3o \u00e9 encontrada: pelo tema da ficha (\u00c1rea \u00b7 Especialidade \u00b7 Tema, copiada da lista de temas desta tela), depois pela p\u00e1gina do recurso e pelo t\u00edtulo da li\u00e7\u00e3o \u2014 nunca pela posi\u00e7\u00e3o no documento. Se\u00e7\u00f5es chamadas \u201cRefer\u00eancias\u201d ou \u201cUso interno\u201d n\u00e3o s\u00e3o importadas. Veja o guia de preenchimento.")
    for n in range(3 if lote else 1):
        doc.add_paragraph("[T\u00edtulo da li\u00e7\u00e3o" + (f" {n + 1}" if lote else "") + "]", style="Heading 1")
        if esp["exemplo_ficha"]:
            doc.add_paragraph("[\u00c1rea \u00b7 Especialidade \u00b7 Tema]" + (" [recomendada]" if r != "medvoice" else " [recomendada; para uma li\u00e7\u00e3o nova, esta ou a linha P\u00e1gina:]"), style="Categoria")
        doc.add_paragraph("P\u00e1gina: [t\u00edtulo da p\u00e1gina]" + (" [opcional]" if r not in ("paginas_60d",) else " [obrigat\u00f3ria]"), style="Categoria")
        if r == "medvoice":
            doc.add_paragraph("\u00c1udio: [arquivo.mp3] [opcional se o nome do documento e do \u00e1udio forem pareados]", style="Categoria")
        for it in ESQUELETO[r]:
            if it[0] == "h":
                doc.add_paragraph(it[2], style=f"Heading {it[1]}")
            elif it[0] == "p":
                doc.add_paragraph(it[1], style="Corpo")
            elif it[0] == "li":
                p = doc.add_paragraph(it[1], style="List Bullet")
                _numpr(p, _num_do_estilo(doc, "List Bullet"), 0)
            elif it[0] == "q":
                doc.add_paragraph(it[1], style="Quote")
        doc.add_paragraph("Refer\u00eancias", style="Heading 2")
        doc.add_paragraph("[Opcional. Refer\u00eancias e notas internas: ficam no arquivo e nunca s\u00e3o publicadas.]", style="Corpo")
    return doc


def exemplo(dados, lote):
    r = dados["resource"]
    rot = RECURSOS[r]["rotulo"]
    doc = novo_documento(r, f"{rot} \u2014 importa\u00e7\u00e3o")
    doc.add_paragraph(f"{rot} \u2014 importa\u00e7\u00e3o", style="Title")
    doc.add_paragraph(linha_versao(r), style="Chamada")
    ls = dados["lote"] if lote else [dados["individual"]]
    nota(doc, ("Exemplo preenchido, " + ("tr\u00eas li\u00e7\u00f5es reais" if lote else "uma li\u00e7\u00e3o real") + " da plataforma, com o conte\u00fado atual em " + dados.get("data", "") + ". Ao importar este arquivo, o resultado esperado \u00e9 \u201cExistente sem altera\u00e7\u00f5es\u201d para todas as li\u00e7\u00f5es" + (" (o \u00e1udio \u00e9 comparado byte a byte com o publicado quando o .mp3 acompanha o arquivo)." if r == "medvoice" else ".")))
    for l in ls:
        licao(doc, l, r)
    return doc


def tabela(doc, cab, linhas):
    t = doc.add_table(rows=1 + len(linhas), cols=len(cab))
    t.style = "Table Grid" if "Table Grid" in {s.name for s in doc.styles} else None
    for ci, c in enumerate(cab):
        cell = t.cell(0, ci)
        cell.paragraphs[0].add_run(c).bold = True
        shd = OxmlElement("w:shd")
        shd.set(qn("w:val"), "clear")
        shd.set(qn("w:fill"), "DCECE8")
        cell._tc.get_or_add_tcPr().append(shd)
    for ri, linha in enumerate(linhas, start=1):
        for ci, c in enumerate(linha):
            t.cell(ri, ci).paragraphs[0].add_run(c)
    doc.add_paragraph()


def guia(r):
    rot = RECURSOS[r]["rotulo"]
    esp = ESPECIFICO[r]
    doc = novo_documento(r, f"Guia de preenchimento \u2014 {rot}")
    doc.add_paragraph(f"Guia de preenchimento \u2014 {rot}", style="Title")
    doc.add_paragraph(linha_versao(r), style="Chamada")
    doc.add_paragraph("O que \u00e9 este arquivo", style="Heading 2")
    doc.add_paragraph(esp["o_que"], style="Corpo")
    doc.add_paragraph("Campos", style="Heading 2")
    campos = [
        ("T\u00edtulo 1", "Obrigat\u00f3rio", "O t\u00edtulo da li\u00e7\u00e3o, como est\u00e1 no site. Mudar o t\u00edtulo muda a li\u00e7\u00e3o; nunca cria uma li\u00e7\u00e3o nova.", "Taquiarritmias Resumos"),
        ("Linha de classifica\u00e7\u00e3o", "Recomendada" if r != "paginas_60d" else "N\u00e3o se aplica", "\u00c1rea \u00b7 Especialidade \u00b7 Tema, copiada da lista de temas desta tela. \u00c9 por ela que o recurso acha a p\u00e1gina do tema.", esp["exemplo_ficha"] or "\u2014"),
        ("P\u00e1gina:", "Obrigat\u00f3ria" if r == "paginas_60d" else "Opcional", "O t\u00edtulo da p\u00e1gina do recurso, quando o tema n\u00e3o a identifica sozinho.", esp["pagina"]),
    ]
    if r == "medvoice":
        campos.append(("\u00c1udio:", "Opcional", "O nome do .mp3 da li\u00e7\u00e3o dentro do .zip. Um \u00e1udio igual ao publicado n\u00e3o muda nada.", "meningites_M.mp3"))
    campos += [
        ("Corpo da li\u00e7\u00e3o", "Conforme o recurso", esp["estrutura"], "\u2014"),
        ("Par\u00e1grafos, listas, tabelas, figuras", "Opcionais", "Texto exatamente como escrito. Negrito, it\u00e1lico, sublinhado, sobrescrito, subscrito, a cor roxa da marca, outras cores e links s\u00e3o mantidos. Marca-texto n\u00e3o \u00e9 reproduzido: a li\u00e7\u00e3o fica em \u201cprecisa de confer\u00eancia\u201d at\u00e9 voc\u00ea tir\u00e1-lo.", "\u2014"),
        ("Refer\u00eancias, Uso interno", "Opcionais", "Se\u00e7\u00f5es com esses t\u00edtulos ficam no arquivo e n\u00e3o s\u00e3o importadas nem publicadas; aparecem listadas na confer\u00eancia.", "\u2014"),
    ]
    tabela(doc, ["Campo", "Obrigat\u00f3rio?", "Como escrever", "Exemplo"], campos)
    doc.add_paragraph("Particularidades", style="Heading 2")
    doc.add_paragraph(esp["particular"], style="Corpo")
    doc.add_paragraph("Quem recebe a li\u00e7\u00e3o", style="Heading 2")
    doc.add_paragraph("O importador procura o tema da ficha, depois a p\u00e1gina do recurso para esse tema e, nela, a li\u00e7\u00e3o pelo t\u00edtulo; nunca pela posi\u00e7\u00e3o no documento. Se mais de uma p\u00e1gina serve, ou se a ficha e a linha \u201cP\u00e1gina:\u201d discordam, voc\u00ea escolhe na tela. Nada \u00e9 criado: \u00e1reas, especialidades, temas e p\u00e1ginas que n\u00e3o existem ficam em \u201cprecisa de confer\u00eancia\u201d. Uma li\u00e7\u00e3o que n\u00e3o est\u00e1 no arquivo continua na p\u00e1gina como est\u00e1: aus\u00eancia n\u00e3o \u00e9 exclus\u00e3o." + (" Uma li\u00e7\u00e3o MedVoice nova entra na p\u00e1gina da especialidade, em ordem alfab\u00e9tica quando a p\u00e1gina j\u00e1 est\u00e1 em ordem alfab\u00e9tica, ou no fim; os v\u00ednculos do tema com o Meu Plano n\u00e3o s\u00e3o criados pela importa\u00e7\u00e3o." if r == "medvoice" else ""), style="Corpo")
    doc.add_paragraph("Resultado de cada li\u00e7\u00e3o", style="Heading 2")
    tabela(doc, ["Resultado", "Significado"], [
        ("Novo", "Li\u00e7\u00e3o que ainda n\u00e3o existe na p\u00e1gina (s\u00f3 no MedVoice, e s\u00f3 com o \u00e1udio). Os demais recursos n\u00e3o criam li\u00e7\u00f5es: um t\u00edtulo diferente \u00e9 a mesma li\u00e7\u00e3o com o t\u00edtulo alterado."),
        ("Existente com altera\u00e7\u00f5es", "O texto, o t\u00edtulo ou o \u00e1udio do arquivo difere do publicado. Gera um rascunho da p\u00e1gina; nada \u00e9 publicado."),
        ("Existente sem altera\u00e7\u00f5es", "Id\u00eantica \u00e0 publicada. N\u00e3o grava nada."),
        ("Precisa de confer\u00eancia", "H\u00e1 algo a decidir (p\u00e1gina amb\u00edgua, marca-texto, imagem diferente, \u00e1udio ausente, p\u00e1gina com rascunho). O motivo aparece na li\u00e7\u00e3o."),
        ("Erro de identifica\u00e7\u00e3o", "N\u00e3o foi poss\u00edvel saber a que p\u00e1gina a li\u00e7\u00e3o pertence. N\u00e3o \u00e9 gravada."),
    ])
    doc.add_paragraph("Publica\u00e7\u00e3o", style="Heading 2")
    doc.add_paragraph("A importa\u00e7\u00e3o s\u00f3 cria rascunhos. Cada p\u00e1gina tem o antes e o depois e a pr\u00e9via; voc\u00ea publica uma p\u00e1gina, as selecionadas ou todas as validadas, pela mesma publica\u00e7\u00e3o do editor. Cancelar a importa\u00e7\u00e3o descarta os rascunhos sem tocar no publicado. Uma p\u00e1gina que j\u00e1 tem rascunho \u00e9 deixada de fora, com aviso." + (" As p\u00e1ginas deste recurso tamb\u00e9m aparecem no MedHelp 60D (completo e independente); a confer\u00eancia avisa e os ids das p\u00e1ginas nunca mudam (marcas e totais por ciclo do 60D se mant\u00eam)." if r in ("formula", "paginas_60d") else ""), style="Corpo")
    doc.add_paragraph("Vers\u00e3o do modelo", style="Heading 2")
    doc.add_paragraph(f"{linha_versao(r)}. A primeira linha do arquivo traz a vers\u00e3o; arquivos sem ela s\u00e3o lidos pelas mesmas regras e a tela avisa. Um arquivo de outro recurso \u00e9 recusado.", style="Corpo")
    return doc


def salvar(doc, caminho):
    doc.save(str(caminho))
    print("ok", caminho)


def main():
    global COM_SLUG
    args = sys.argv[1:]
    if "--slug" in args:
        COM_SLUG = True
        args.remove("--slug")
    if args and args[0] == "--corpus":
        dados = json.loads(Path(args[1]).read_text(encoding="utf-8"))
        saida = Path(args[args.index("--out") + 1])
        r = dados["resource"]
        doc = novo_documento(r, f"{RECURSOS[r]['rotulo']} \u2014 corpus")
        doc.add_paragraph(f"{RECURSOS[r]['rotulo']} \u2014 corpus", style="Title")
        doc.add_paragraph(linha_versao(r), style="Chamada")
        for l in dados["lessons"]:
            licao(doc, l, r)
        salvar(doc, saida)
        return
    entrada = Path(args[0])
    dados = json.loads(entrada.read_text(encoding="utf-8"))
    pasta = Path(args[1]) if len(args) > 1 else RAIZ / "app" / "src" / "content" / "importacao"
    pasta.mkdir(parents=True, exist_ok=True)
    r = dados["resource"]
    arq = RECURSOS[r]["arquivo"]
    salvar(modelo(r, False), pasta / f"modelo-{arq}-individual-v{VERSAO}.docx")
    salvar(modelo(r, True), pasta / f"modelo-{arq}-lote-v{VERSAO}.docx")
    salvar(exemplo(dados, False), pasta / f"exemplo-{arq}-individual-v{VERSAO}.docx")
    salvar(exemplo(dados, True), pasta / f"exemplo-{arq}-lote-v{VERSAO}.docx")
    salvar(guia(r), pasta / f"guia-{arq}-v{VERSAO}.docx")


if __name__ == "__main__":
    main()
