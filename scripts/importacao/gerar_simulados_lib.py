# -*- coding: utf-8 -*-
"""
Importacao I4 (Karina 2026-12-13): conversao do conteudo PUBLICADO de Pegada INEP / Mini Simulados / Simulados 100Q
(HTML da plataforma) para paragrafos do Word, no formato do modelo MHS-SQ v1. Usada pelo gerador dos modelos e dos
exemplos e pelo teste de fidelidade (que gera um .docx com TODAS as questoes publicadas e exige "sem alteracoes").

Nao acessa banco de dados nem rede: le o JSON da copia (dump) e as imagens ja baixadas.
"""
import hashlib
import html as htmllib
import importlib.util
import re
from html.parser import HTMLParser
from pathlib import Path

AQUI = Path(__file__).resolve().parent

# reutiliza o documento-base, os estilos e a tabela do gerador das questoes oficiais (I1)
_spec = importlib.util.spec_from_file_location("gerador_qo", AQUI / "gerar-modelos-questoes-oficiais.py")
qo = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(qo)  # so define; main() nao roda fora de __main__

LETRAS = "ABCDE"
TEMPLATE_ID = "MHS-SQ"
TEMPLATE_VERSION = 1
qo.VERSAO_LINHA = f"Modelo {TEMPLATE_ID} · versão {TEMPLATE_VERSION}"

RECURSOS = {
    "pegada_inep": {"rotulo": "Pegada INEP", "prefixo": "pegada", "slug": "pegada-inep"},
    "mini_simulados": {"rotulo": "Mini Simulados", "prefixo": "mini", "slug": "mini-simulados"},
    "simulados_100q": {"rotulo": "Simulados 100Q", "prefixo": "sim100", "slug": "simulados-100q"},
}


class Irreversivel(Exception):
    """O HTML da plataforma tem algo que nao da para reverter exatamente."""


# ═══════════════════════════ HTML da plataforma -> blocos ═══════════════════════════
class _Blocos(HTMLParser):
    """Le o HTML de uma questao/comentario e devolve blocos:
    ('h3', texto) ('source', segs) ('p', segs) ('li', segs) ('h4', texto) ('table', linhas) ('figure', url) ('img', url)."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.blocos = []
        self._seg = None          # segs do paragrafo aberto
        self._tag = None
        self._classe = ""
        self._tabela = None
        self._linha = None
        self._celula = None
        self._figura = False
        self._pilha = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        self._pilha.append(tag)
        if tag in ("h3", "h4", "p", "li"):
            self._tag, self._seg, self._classe = tag, [], a.get("class", "")
        elif tag == "br":
            if self._celula is not None:
                self._celula.append(("br",))
            elif self._seg is not None:
                self._seg.append(("br",))
            else:
                raise Irreversivel("br fora de paragrafo")
        elif tag == "table":
            self._tabela = []
        elif tag == "tr" and self._tabela is not None:
            self._linha = []
        elif tag in ("td", "th") and self._linha is not None:
            self._celula = []
        elif tag == "img":
            self.blocos.append(("figure" if self._figura else "img", a.get("src", "")))
        elif tag == "figure":
            self._figura = True
        elif tag in ("strong", "ul", "div", "a", "em", "b", "i", "sup", "sub", "u", "span"):
            if tag in ("em", "b", "i", "sup", "sub", "u", "span"):
                raise Irreversivel(f"formatacao <{tag}> no HTML publicado")
        else:
            raise Irreversivel(f"tag <{tag}>")

    def handle_endtag(self, tag):
        if self._pilha and self._pilha[-1] == tag:
            self._pilha.pop()
        if tag in ("h3", "h4", "p", "li") and self._seg is not None and self._celula is None:
            if tag == "h3":
                self.blocos.append(("h3", self._texto(self._seg)))
            elif tag == "h4":
                self.blocos.append(("h4", self._texto(self._seg)))
            elif tag == "p" and "quiz-source" in self._classe:
                self.blocos.append(("source", self._seg))
            else:
                self.blocos.append((tag, self._seg))
            self._seg, self._tag, self._classe = None, None, ""
        elif tag in ("td", "th") and self._celula is not None:
            self._linha.append(self._celula)
            self._celula = None
        elif tag == "tr" and self._linha is not None:
            self._tabela.append(self._linha)
            self._linha = None
        elif tag == "table" and self._tabela is not None:
            self.blocos.append(("table", self._tabela))
            self._tabela = None
        elif tag == "figure":
            self._figura = False

    def handle_data(self, data):
        if self._celula is not None:
            self._celula.append(("t", data))
        elif self._seg is not None:
            self._seg.append(("t", data))
        elif data.strip():
            raise Irreversivel(f"texto solto: {data[:40]!r}")

    @staticmethod
    def _texto(segs):
        return "".join(s[1] for s in segs if s[0] == "t")


def blocos(h):
    p = _Blocos()
    p.feed(h or "")
    p.close()
    return p.blocos


def segs_texto(segs):
    return "".join(s[1] if s[0] == "t" else "\n" for s in segs)


def junta(segs):
    """Une segmentos 't' vizinhos."""
    out = []
    for s in segs:
        if s[0] == "t" and out and out[-1][0] == "t":
            out[-1] = ("t", out[-1][1] + s[1])
        else:
            out.append(s)
    return out


# ═══════════════════════════ questao publicada -> modelo da questao ═══════════════════════════
def _numero(h3):
    m = re.match(r"Quest[ãa]o\s+(\d+)$", h3.strip())
    if not m:
        raise Irreversivel(f"cabecalho inesperado: {h3!r}")
    return int(m.group(1))


def questao_publicada(recurso, pagina, q, imagens):
    """Devolve o dicionario da questao no formato do documento; levanta Irreversivel se algo nao reverte."""
    bl = blocos(q["question"])
    if not bl or bl[0][0] != "h3":
        raise Irreversivel("sem cabecalho")
    numero = _numero(bl[0][1])
    resto = bl[1:]
    fonte = None
    if resto and resto[0][0] == "source":
        fonte = junta(resto[0][1])
        resto = resto[1:]
    enunciado = []
    for tipo, c in resto:
        if tipo == "p":
            enunciado.append(("p", junta(c)))
        elif tipo == "table":
            enunciado.append(("table", [[junta(cel) for cel in ln] for ln in c]))
        elif tipo == "figure":
            enunciado.append(("figure", c))
        else:
            raise Irreversivel(f"bloco {tipo} no enunciado")
    midia = q.get("media_url")
    if midia:
        enunciado.append(("figure", midia))  # Mini Simulados / 100Q: a figura unica do enunciado e a midia da questao
    opcoes = []
    certa = None
    for i, a in enumerate(q["answers"]):
        m = re.fullmatch(r"<div><strong>(.*)</strong></div>", a["text"], re.S)
        if not m:
            raise Irreversivel(f"alternativa fora do padrao: {a['text'][:50]!r}")
        texto = htmllib.unescape(m.group(1))
        # a plataforma guarda "(A) texto" dentro do <strong>; o documento tem a letra uma vez so
        pref = f"({LETRAS[i]}) "
        if not texto.startswith(pref):
            raise Irreversivel(f"alternativa sem a letra esperada: {texto[:40]!r}")
        texto = texto[len(pref):]
        opcoes.append({"texto": texto, "feedback": a.get("feedback") or "", "correta": bool(a["correct"])})
        if a["correct"]:
            if certa is not None:
                raise Irreversivel("mais de uma correta")
            certa = i
    if certa is None:
        raise Irreversivel("sem alternativa correta")
    comentario, resumo = [], []
    exp = blocos(q.get("explanation_html") or "")
    modo = None
    for tipo, c in exp:
        if tipo == "h4":
            modo = {"Comentário": "c", "Conceito-chave": "r"}.get(c)
            if modo is None:
                raise Irreversivel(f"titulo {c!r} no comentario")
        elif modo == "c":
            if tipo in ("p", "li"):
                comentario.append((tipo, junta(c)))
            elif tipo == "table":
                comentario.append(("table", [[junta(cel) for cel in ln] for ln in c]))
            else:
                raise Irreversivel(f"bloco {tipo} no comentario")
        elif modo == "r":
            if tipo == "li":
                resumo.append(junta(c))
            else:
                raise Irreversivel(f"bloco {tipo} no resumo")
        else:
            raise Irreversivel("explicacao sem titulo")
    return {
        "numero": numero,
        "fonte": fonte,
        "enunciado": enunciado,
        "opcoes": opcoes,
        "certa": certa,
        "comentario": comentario,
        "resumo": resumo,
    }


def titulo_questao(recurso, simulado, numero, especialidade=None):
    if recurso == "pegada_inep":
        return f"Questão {numero} — Simulado {simulado}"
    if recurso == "mini_simulados":
        return f"{especialidade} | Simulado {simulado} · Questão {numero}"
    return f"Simulado 100Q {simulado} · Questão {numero}"


def escrever_questao(doc, recurso, simulado, especialidade, q, imagens, primeira, rotulo_figura=True):
    """Escreve uma questao no formato MHS-SQ v1 (o mesmo que o leitor le)."""
    qo.par(doc, "Heading 1", titulo_questao(recurso, simulado, q["numero"], especialidade), quebra_pagina=not primeira)
    if q["fonte"] is not None:
        qo.par(doc, "Categoria", _segs_docx(q["fonte"]))
    for tipo, c in q["enunciado"]:
        if tipo == "p":
            qo.par(doc, "Corpo", _segs_docx(c))
        elif tipo == "table":
            _tabela(doc, c)
        else:
            _figura(doc, c, imagens)
    for i, o in enumerate(q["opcoes"]):
        p = doc.add_paragraph(style="Opcao")
        r = p.add_run(f"({LETRAS[i]}) {o['texto']}")
        r.bold = True
    c = q["opcoes"][q["certa"]]
    qo.par(doc, "Resposta", f"Alternativa correta: ({LETRAS[q['certa']]}) {c['texto']}")
    if q["comentario"]:
        qo.par(doc, "Secao", "Comentário")
        _comentario(doc, q["comentario"])
    erradas = [(i, o) for i, o in enumerate(q["opcoes"]) if o["feedback"]]
    if erradas:
        qo.par(doc, "Secao", "Por que as outras estão erradas?")
        for i, o in erradas:
            p = doc.add_paragraph(style="Anotacao")
            p.add_run(f"({LETRAS[i]})  ").bold = True
            p.add_run(o["feedback"])
    if q["resumo"]:
        qo.par(doc, "Secao", "Conceito-chave")
        for segs in q["resumo"]:
            qo.par_marca(doc, "•", _segs_docx(segs))


def _segs_docx(segs):
    out = []
    for s in segs:
        out.append(("br",) if s[0] == "br" else ("t", s[1]))
    return out


def _comentario(doc, itens):
    for tipo, c in itens:
        if tipo == "p":
            qo.par(doc, "Anotacao", _segs_docx(c))
        elif tipo == "li":
            qo.par_marca(doc, "•", _segs_docx(c))
        else:
            _tabela(doc, c)


def _tabela(doc, linhas):
    cel = lambda c: segs_texto(c).split("\n") if c else [""]
    qo.tabela(doc, [[cel(c) for c in ln] for ln in linhas], negrito_cabecalho=True)


def _figura(doc, url, imagens):
    arq = imagens.get(url)
    if arq is None:
        raise Irreversivel(f"imagem nao baixada: {url}")
    p = doc.add_paragraph(style="Corpo")
    p.add_run().add_picture(str(arq), width=None)


def sha256_arquivo(caminho):
    return hashlib.sha256(Path(caminho).read_bytes()).hexdigest()
