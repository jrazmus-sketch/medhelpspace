#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
Importacao I4 (Karina 2026-12-13): gera os documentos Word da importacao de Pegada INEP, Mini Simulados e Simulados 100Q
(Modelo MHS-SQ, versao 1), 5 por recurso:

  modelo-<recurso>-individual-v1.docx    modelo em branco, uma questao
  modelo-<recurso>-lote-v1.docx          modelo em branco, tres questoes em sequencia
  exemplo-<recurso>-individual-v1.docx   conteudo ATUAL da plataforma (copia de teste), uma questao
  exemplo-<recurso>-lote-v1.docx         conteudo ATUAL da plataforma, varias questoes
  guia-<recurso>-v1.docx                 guia de preenchimento (obrigatorio x opcional, o que a importacao faz)

Modo de fidelidade (nao grava nada em app/): um .docx por pagina com TODAS as questoes publicadas, para o teste
app/scripts/importacao/fidelidade-simulados.ts (importar cada um deve dar "sem alteracoes").

Uso (sem -I; python-docx esta no site-packages do usuario):
  python scripts/importacao/gerar-modelos-simulados.py --dump dump.json --imagens pasta-de-imagens [--saida pasta]
  python scripts/importacao/gerar-modelos-simulados.py --dump dump.json --imagens pasta --fidelidade pasta-de-saida

dump.json: leitura somente-leitura da COPIA de teste (paginas e questoes dos tres recursos). Nao acessa banco nem rede.
"""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gerar_simulados_lib as L  # noqa: E402
from gerar_simulados_lib import Irreversivel, RECURSOS, qo  # noqa: E402

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

NOTA = lambda t: ("nota", t)
LINHA_MODELO = lambda rec: f"Modelo MHS-SQ · versão 1 · {RECURSOS[rec]['rotulo']}"


# ═══════════════════════════ documento ═══════════════════════════
def novo(rec, rodape, titulo_core, notas):
    doc = qo.novo_documento(rodape, titulo_core)
    qo.par(doc, "Title", f"{RECURSOS[rec]['rotulo']} — importação")
    qo.par(doc, "Chamada", LINHA_MODELO(rec))
    for n in notas:
        qo.par(doc, "Pequeno", n)
    return doc


def salvar(doc, caminho):
    caminho.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(caminho))
    print("  ", caminho.name)


# ═══════════════════════════ modelos em branco ═══════════════════════════
def questao_modelo(rec, doc, n, primeira):
    simulado = "[número do simulado]"
    num = f"[número da questão]" if n == 1 else f"[número da questão {n}]"
    if rec == "pegada_inep":
        titulo = f"Questão {num} — Simulado {simulado}"
    elif rec == "mini_simulados":
        titulo = f"[Especialidade] | Simulado {simulado} · Questão {num}"
    else:
        titulo = f"Simulado 100Q {simulado} · Questão {num}"
    qo.par(doc, "Heading 1", titulo, quebra_pagina=not primeira)
    if rec == "pegada_inep":
        qo.par(doc, "Categoria", [("t", "[BANCA] | Questão original [número] | [ano]"), ("br",), NOTA("[opcional: observação de origem, na linha de baixo; apague a linha se não houver]")])
    qo.par(doc, "Corpo", [NOTA("[Enunciado: um parágrafo por trecho. Tabelas e figuras entram aqui, na ordem em que devem aparecer.]")])
    for letra in "ABCD":
        p = doc.add_paragraph(style="Opcao")
        p.add_run(f"({letra}) [texto da alternativa {letra}]").bold = True
    qo.par(doc, "Resposta", "Alternativa correta: ([letra]) [texto da alternativa correta]")
    qo.par(doc, "Secao", "Comentário")
    qo.par(doc, "Anotacao", [NOTA("[Comentário: um parágrafo por trecho; marcadores viram lista.]")])
    qo.par(doc, "Secao", [("t", "Por que as outras estão erradas?"), NOTA(" [seção opcional: apague o título e as linhas se não for usar]")])
    for letra in "ABC":
        p = doc.add_paragraph(style="Anotacao")
        p.add_run(f"({letra})  ").bold = True
        p.add_run("[por que a alternativa está errada" + (" — uma linha para cada alternativa incorreta]" if letra == "A" else "]"))
    qo.par(doc, "Secao", [("t", "Conceito-chave"), NOTA(" [seção opcional]")])
    qo.par_marca(doc, "•", [NOTA("[conceito-chave: um marcador por item]")])


NOTA_COMO_USAR = (
    "Como usar: troque cada texto entre colchetes pelo conteúdo e apague as linhas marcadas como opcionais. "
    "Tudo o que estiver entre colchetes e não for trocado seria importado como texto: confira antes de enviar."
)


def modelo(rec, quantas):
    nome = "individual" if quantas == 1 else "lote"
    doc = novo(rec, f"Modelo {nome}", f"{RECURSOS[rec]['rotulo']} — modelo {nome}", [NOTA_COMO_USAR])
    for n in range(1, quantas + 1):
        questao_modelo(rec, doc, n, n == 1)
    return doc


# ═══════════════════════════ exemplos (conteudo atual da copia) ═══════════════════════════
def carregar(dump, imgs):
    """Paginas do dump e o mapa url -> arquivo baixado (nome = sha1(url)[:16] + extensao, como o script de download)."""
    paginas = json.loads(Path(dump).read_text(encoding="utf-8"))
    urls = set()
    for p in paginas:
        for q in p["questions"]:
            urls.update(re.findall(r'<img src="([^"]+)"', q["question"]))
            urls.update(re.findall(r'<img src="([^"]+)"', q.get("explanation_html") or ""))
            if q.get("media_url"):
                urls.add(q["media_url"])
    imagens = {}
    for url in urls:
        arq = Path(imgs) / f"{hashlib.sha1(url.encode()).hexdigest()[:16]}.{url.rsplit('.', 1)[-1]}"
        if arq.exists():
            imagens[url] = arq
    return paginas, imagens


def numero_simulado(slug):
    return int(re.search(r"(\d+)$", slug).group(1))


def recurso_da_pagina(p):
    if re.match(r"^pegada-inep-\d+$", p["slug"]):
        return "pegada_inep"
    if re.match(r"^simulado-100q-\d+$", p["slug"]):
        return "simulados_100q"
    return "mini_simulados"


def convertidas(paginas, imagens):
    """(pagina, recurso, questao convertida) de tudo o que reverte; o resto vai para a lista de excecoes."""
    ok, excecoes = [], []
    for p in paginas:
        rec = recurso_da_pagina(p)
        for q in p["questions"]:
            try:
                ok.append((p, rec, L.questao_publicada(rec, p, q, imagens), q))
            except Irreversivel as e:
                excecoes.append((p["slug"], q["id"], str(e)))
    return ok, excecoes


def escolher(ok, rec):
    """Questoes reais que mostram o formato: a da Karina (DPOC), uma com figura, uma com tabela no enunciado, uma com
    observacao na origem, uma com tabela no comentario."""
    lista = [x for x in ok if x[1] == rec]

    def acha(pred, excl):
        for x in lista:
            if x not in excl and pred(x):
                return x
        return None

    tem = lambda x, tipo: any(t == tipo for t, _ in x[2]["enunciado"])
    escolhidas = []
    if rec == "pegada_inep":
        for slug, num in (("pegada-inep-16", 11), ("pegada-inep-25", 23)):
            x = acha(lambda y: y[0]["slug"] == slug and y[2]["numero"] == num, escolhidas)
            if x:
                escolhidas.append(x)
        for pred in (lambda y: tem(y, "figure"), lambda y: y[2]["fonte"] and any(s[0] == "br" for s in y[2]["fonte"]), lambda y: any(t == "table" for t, _ in y[2]["comentario"])):
            x = acha(pred, escolhidas)
            if x:
                escolhidas.append(x)
    elif rec == "mini_simulados":
        for slug, num in (("pneumologia-simulado-3", 5), ("pneumologia-simulado-5", 5)):
            x = acha(lambda y: y[0]["slug"] == slug and y[2]["numero"] == num, escolhidas)
            if x:
                escolhidas.append(x)
        for pred in (lambda y: tem(y, "figure"), lambda y: tem(y, "table")):
            x = acha(pred, escolhidas)
            if x:
                escolhidas.append(x)
    return escolhidas


def questao_exemplo_100q(n, doc, primeira):
    """Simulados 100Q ainda nao tem questoes publicadas: o exemplo e um texto ficticio, claramente marcado."""
    qo.par(doc, "Heading 1", f"Simulado 100Q 7 · Questão {n}", quebra_pagina=not primeira)
    qo.par(doc, "Corpo", f"EXEMPLO (não importe este arquivo): enunciado fictício da questão {n} do Simulado 100Q 7. Paciente de 54 anos com tosse há duas semanas. Qual é a conduta?")
    textos = ["Primeira conduta de exemplo.", "Segunda conduta de exemplo.", "Terceira conduta de exemplo.", "Quarta conduta de exemplo."]
    for i, t in enumerate(textos):
        p = doc.add_paragraph(style="Opcao")
        p.add_run(f"({L.LETRAS[i]}) {t}").bold = True
    qo.par(doc, "Resposta", f"Alternativa correta: (B) {textos[1]}")
    qo.par(doc, "Secao", "Comentário")
    qo.par(doc, "Anotacao", "Comentário de exemplo: explica por que a alternativa B é a correta.")
    qo.par(doc, "Secao", "Por que as outras estão erradas?")
    for i in (0, 2, 3):
        p = doc.add_paragraph(style="Anotacao")
        p.add_run(f"({L.LETRAS[i]})  ").bold = True
        p.add_run(f"Por que a alternativa {L.LETRAS[i]} está errada (exemplo).")
    qo.par(doc, "Secao", "Conceito-chave")
    qo.par_marca(doc, "•", "Conceito-chave de exemplo.")


NOTA_EXEMPLO_FIM = (
    "Conteúdo atual da plataforma na cópia de teste em 13/12/2026. Ao importar este arquivo, o resultado esperado é "
    "“Existente sem alterações” em todas as questões: nada seria gravado."
)
NOTA_EXEMPLO_100Q = (
    "Exemplo com texto fictício: os Simulados 100Q ainda não têm questões publicadas. Não importe este arquivo: "
    "use-o só para ver o formato. Uma questão nova entra no fim da página do simulado, na ordem do número."
)


def exemplo(rec, quantas, ok, imagens):
    nome = "individual" if quantas == 1 else "lote"
    if rec == "simulados_100q":
        doc = novo(rec, f"Exemplo {nome}", f"{RECURSOS[rec]['rotulo']} — exemplo {nome}", [NOTA_EXEMPLO_100Q])
        for n in range(1, quantas + 1):
            questao_exemplo_100q(n, doc, n == 1)
        return doc
    escolhidas = escolher(ok, rec)
    escolhidas = escolhidas[:1] if quantas == 1 else escolhidas
    doc = novo(rec, f"Exemplo {nome}", f"{RECURSOS[rec]['rotulo']} — exemplo {nome}", [NOTA_EXEMPLO_FIM])
    for i, (p, r, q, _) in enumerate(escolhidas):
        L.escrever_questao(doc, r, numero_simulado(p["slug"]), p.get("specialty"), q, imagens, i == 0)
    return doc


# ═══════════════════════════ guias ═══════════════════════════
def item(doc, texto):
    qo.par_marca(doc, "•", texto)


def guia(rec):
    r = RECURSOS[rec]["rotulo"]
    doc = novo(rec, "Guia", f"{r} — guia de preenchimento", ["Guia do modelo MHS-SQ versão 1. Os modelos em branco, os exemplos e este guia ficam em Admin › Conteúdo › Importar, em “Modelos e orientações”."])
    P = lambda t: qo.par(doc, "Corpo", t)
    S = lambda t: qo.par(doc, "Secao", t)

    S("O que a importação faz")
    P("A importação lê o arquivo Word, compara cada questão com a página publicada e grava o resultado nos RASCUNHOS das páginas. Nada é publicado por ela: você confere, pré-visualiza e publica depois, página por página, com as mesmas validações do editor. Enquanto não publicar, o que os alunos veem não muda, e a importação pode ser cancelada sem tocar no que está publicado.")
    if rec == "pegada_inep":
        S("Como a questão é identificada")
        P("A questão da Pegada INEP é identificada por três dados juntos: o número do simulado, o número da questão e a linha de origem (banca | Questão original N | ano). A linha de origem é obrigatória e precisa ser igual à publicada: se for diferente, a questão é um erro de identificação e nada é gravado.")
        P("A composição e a ordem do simulado nunca mudam pela importação: um número que a página não tem é um erro de identificação. Uma questão só é retirada de um simulado pelo caminho próprio de arquivamento, nunca por importação. Resultados já feitos pelos alunos não mudam.")
    elif rec == "mini_simulados":
        S("Como a questão é identificada")
        P("A questão dos Mini Simulados por área é identificada pela especialidade, o número do simulado e o número da questão, escritos no título: “Pneumologia | Simulado 3 · Questão 5”. A especialidade precisa existir no cadastro: a importação nunca cria áreas, especialidades, temas nem páginas.")
        P("A composição e a ordem do simulado nunca mudam pela importação: um número que a página não tem é um erro de identificação. Resultados já feitos pelos alunos não mudam.")
    else:
        S("Como a questão é identificada")
        P("A questão dos Simulados 100Q é identificada pelo número do simulado e pelo número da questão, escritos no título: “Simulado 100Q 2 · Questão 14”. A composição e a ordem são fixas: uma questão que já existe é atualizada no lugar; uma questão nova só entra se continuar a sequência da página (a seguinte à última), até 100. A importação nunca remove questão: o que o arquivo não menciona fica como está.")
        P("As mesmas páginas aparecem no MedHelp 60D (completo e independente): a análise avisa, em cada questão, “esta página também aparece no MedHelp 60D”. O resultado do 60D segue congelado como na pré-visualização.")

    S("Como preencher: obrigatório e opcional")
    linhas = [["Parte", "Obrigatória?", "Como escrever"]]
    if rec == "pegada_inep":
        linhas += [["Título", "Sim", "Questão 11 — Simulado 16"], ["Linha de origem", "Sim", "SES-GO | Questão original 36 | 2024 (e, na linha de baixo, a observação de origem, se a questão publicada tiver)"]]
    elif rec == "mini_simulados":
        linhas += [["Título", "Sim", "Pneumologia | Simulado 3 · Questão 5"]]
    else:
        linhas += [["Título", "Sim", "Simulado 100Q 2 · Questão 14"]]
    linhas += [
        ["Enunciado", "Sim", "Um parágrafo por trecho; tabelas e figuras na ordem em que aparecem"],
        ["Alternativas", "Sim", "De 2 a 5, em ordem, cada uma começando por (A), (B)…"],
        ["Alternativa correta", "Sim", "Alternativa correta: (B) texto, ou Gabarito: B"],
        ["Comentário", "Não", "Se faltar, o comentário publicado é mantido"],
        ["Por que as outras estão erradas?", "Não", "Uma linha “(A)  texto” por alternativa; a que não for mencionada mantém o texto publicado"],
        ["Conceito-chave", "Não", "Um marcador por item (ou “CONCEITO-CHAVE  texto” na mesma linha); se faltar, o publicado é mantido"],
        ["Referências", "Não", "Fica no arquivo para o controle interno: é ignorada e listada na análise, nunca publicada"],
    ]
    qo.tabela(doc, linhas, negrito_cabecalho=True)

    S("O que é reproduzido e o que precisa de conferência")
    item(doc, "O texto é usado palavra por palavra, sem correção, resumo ou reescrita.")
    item(doc, "Formatação: negrito (o parágrafo inteiro ou só uma parte dele), itálico, sublinhado, sobrescrito e subscrito são reproduzidos no enunciado e no comentário. Em “Por que as outras estão erradas?” a plataforma mostra texto simples: formatação no texto dessas linhas fica em “precisa de conferência” até ser retirada (o rótulo “(A)” em negrito é aceito). Marcadores viram lista; a lista numerada automática do Word não é reproduzida.")
    item(doc, "Quando a formatação não puder ser mantida pela plataforma, o bloco fica “Precisa de conferência” com a indicação exata do trecho, e só é importado depois da correção ou se você desmarcar o bloco.")
    item(doc, "Imagens: até 10 no enunciado, na ordem em que aparecem (PNG, JPEG, GIF ou WebP). Imagens novas ficam no armazenamento protegido junto com o rascunho e só chegam ao site na publicação.")
    item(doc, "Algo que a importação não reconhece nunca é descartado em ssilêncio: aparece listado na análise.")

    S("Questão nova, existente e sem alterações")
    item(doc, "Existente sem alterações: o conteúdo do arquivo é igual ao publicado; nada é gravado.")
    item(doc, "Existente com alterações: só os blocos diferentes vão para o rascunho; a análise mostra o publicado e o importado lado a lado.")
    item(doc, "Alteração de gabarito: segue a regra da Etapa 3 da pré-visualização (motivo obrigatório, registrado) e é publicada pelo editor da página.")
    item(doc, "Página com rascunho em andamento: a questão fica de fora, com aviso, até a página ficar livre.")
    item(doc, "Um arquivo já importado antes pode ser importado de novo: a importação anterior só é lembrada na tela.")

    S("Individual e em lote")
    P("O modelo individual tem uma questão; o modelo em lote tem várias, uma depois da outra, cada uma com seu título. O arquivo em lote pode misturar simulados. O mesmo leitor serve aos dois: a modalidade escolhida na tela só confere se o arquivo tem uma questão ou várias.")

    S("Versão do modelo")
    P(f"Este guia é do modelo MHS-SQ, versão 1. A linha “{LINHA_MODELO(rec)}” no início do documento diz a versão: mantenha-a. Um documento sem essa linha (como os que você já usa) também é lido, com as mesmas regras.")
    return doc


# ═══════════════════════════ fidelidade ═══════════════════════════
def fidelidade(ok, imagens, saida):
    n = 0
    por_pagina = {}
    for p, rec, q, _ in ok:
        por_pagina.setdefault(p["slug"], (p, rec, []))[2].append(q)
    for slug, (p, rec, qs) in por_pagina.items():
        doc = novo(rec, "Fidelidade", f"Fidelidade {slug}", [])
        for i, q in enumerate(qs):
            L.escrever_questao(doc, rec, numero_simulado(slug), p.get("specialty"), q, imagens, i == 0)
        salvar(doc, Path(saida) / f"{slug}.docx")
        n += 1
    return n


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dump", required=True)
    ap.add_argument("--imagens", required=True)
    ap.add_argument("--saida", default=str(Path(__file__).resolve().parents[2] / "app" / "src" / "content" / "importacao"))
    ap.add_argument("--fidelidade")
    a = ap.parse_args()
    paginas, imagens = carregar(a.dump, a.imagens)
    ok, excecoes = convertidas(paginas, imagens)
    print(f"{len(ok)} questões revertidas, {len(excecoes)} não revertem")
    for e in excecoes[:30]:
        print("  EXCECAO", e)
    if a.fidelidade:
        n = fidelidade(ok, imagens, a.fidelidade)
        Path(a.fidelidade, "excecoes.json").write_text(json.dumps(excecoes, ensure_ascii=False, indent=1), encoding="utf-8")
        print(n, "documentos de fidelidade")
        return
    saida = Path(a.saida)
    for rec, d in RECURSOS.items():
        pre = d["slug"]
        salvar(modelo(rec, 1), saida / f"modelo-{pre}-individual-v1.docx")
        salvar(modelo(rec, 3), saida / f"modelo-{pre}-lote-v1.docx")
        salvar(exemplo(rec, 1, ok, imagens), saida / f"exemplo-{pre}-individual-v1.docx")
        salvar(exemplo(rec, 4, ok, imagens), saida / f"exemplo-{pre}-lote-v1.docx")
        salvar(guia(rec), saida / f"guia-{pre}-v1.docx")


if __name__ == "__main__":
    main()
