#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
Importacao I5 (Karina 2026-12-13): gera o guia Word da importacao de AudioCards (audio), "Orientacoes MHS-AC, versao 1":

  guia-audiocards-v1.docx   guia de preenchimento: o .zip, o nome de cada arquivo, obrigatorio x opcional,
                            o que a importacao faz e nunca faz, e (no fim) o nome de arquivo de CADA AudioCard atual.

Nao ha "modelo em branco" nem "exemplo preenchido" para preencher: a entrega e um .zip de MP3 e o tema vem do nome de cada
arquivo. O que faz as vezes do exemplo e a tabela final do guia, gerada do conteudo ATUAL da plataforma (copia de teste).

Uso (sem -I; python-docx esta no site-packages do usuario):
  python scripts/importacao/gerar-modelos-audiocards.py --dump acdump.json [--saida pasta]

acdump.json: leitura somente-leitura da COPIA de teste (os AudioCards publicados). Nao acessa banco nem rede.
"""
import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gerar_simulados_lib as L  # noqa: E402,F401  (reutiliza o documento-base e os estilos do gerador I1)
from gerar_simulados_lib import qo  # noqa: E402

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

TEMPLATE_ID = "MHS-AC"
TEMPLATE_VERSION = 1
LINHA_MODELO = f"Orientações {TEMPLATE_ID} · versão {TEMPLATE_VERSION} · AudioCards (áudio)"
qo.VERSAO_LINHA = f"Orientações {TEMPLATE_ID} · versão {TEMPLATE_VERSION}"


def slug(texto):
    """O mesmo que slugOf() de app/src/lib/import/audiocards.ts: minusculas, sem acento, palavras ligadas por hifen."""
    t = unicodedata.normalize("NFD", texto)
    t = "".join(c for c in t if unicodedata.category(c) != "Mn").lower()
    return re.sub(r"[^a-z0-9]+", "-", t).strip("-")


def item(doc, texto):
    qo.par_marca(doc, "•", texto)


def guia(lessons):
    doc = qo.novo_documento("Guia", "AudioCards — guia de preenchimento")
    qo.par(doc, "Title", "AudioCards (áudio) — importação")
    qo.par(doc, "Chamada", LINHA_MODELO)
    qo.par(doc, "Pequeno", "Guia da importação de áudio dos AudioCards. Este guia fica em Admin › Conteúdo › Importar, em “Modelos e orientações”.")
    P = lambda t: qo.par(doc, "Corpo", t)
    S = lambda t: qo.par(doc, "Secao", t)

    S("O que a importação faz")
    P("A importação lê um arquivo .zip que contém só os áudios em MP3, descobre a que AudioCard cada áudio pertence pelo TEMA que está no nome do arquivo e guarda o áudio novo em uma área protegida, como o áudio pendente daquele AudioCard. Nada é publicado por ela: você ouve, compara com o áudio publicado e publica depois, áudio por áudio ou todos de uma vez, pelo mesmo caminho do botão “Publicar áudio” do AudioCard. Enquanto não publicar, o que os alunos ouvem não muda, e a importação pode ser cancelada sem tocar no que está publicado.")

    S("Como o AudioCard é identificado")
    P("Pelo tema que está no nome do arquivo, do jeito que as suas entregas sempre foram nomeadas. Maiúsculas, acentos, hífens e sublinhados não contam; a letra do áudio no fim do nome (_A ou -A) e a extensão .mp3 são tiradas antes da busca.")
    item(doc, "bradiarritmias_A.mp3 → o AudioCard “Bradiarritmias” (Cardiologia).")
    item(doc, "cirurgia-geral__apendicite-A.mp3 → com a especialidade antes do tema, separada por dois sublinhados: serve para quando o mesmo tema existe em mais de uma especialidade.")
    item(doc, "Tema que existe em duas especialidades e arquivo sem a especialidade: o arquivo fica em “Precisa de conferência” e você escolhe o AudioCard na tela. Nada é decidido sozinho.")
    item(doc, "Tema que nenhum AudioCard tem (por exemplo, um tema que mudou de nome): o arquivo fica em “Precisa de conferência”, com as sugestões mais parecidas, e você escolhe o AudioCard ou deixa o arquivo de fora.")
    item(doc, "Pasta dentro do .zip: pode haver pastas (por exemplo, uma por especialidade). Elas só servem para desempatar quando o tema existe em duas especialidades; o que decide é o nome do arquivo.")
    item(doc, "Dois arquivos do .zip para o mesmo AudioCard: nenhum dos dois é importado até o .zip ser corrigido.")

    S("O que a importação nunca faz")
    item(doc, "Não troca o áudio publicado: o áudio novo só passa a valer na publicação, com um nome de arquivo novo na CDN. O áudio anterior continua guardado no histórico do AudioCard e pode ser restaurado.")
    item(doc, "Não escreve a transcrição do AudioCard: o texto é gerado dos Flashcards pelo sistema. Para mudar o texto, mude os Flashcards (a importação de Flashcards faz isso).")
    item(doc, "Não cria AudioCard, grupo, tema ou página, e não apaga nenhum áudio.")
    item(doc, "Não suspende áudio: nenhum áudio é suspenso automaticamente; quando um áudio precisa de revisão, o painel de AudioCards avisa e a decisão é sua.")
    item(doc, "Não mexe nos AudioCards que o .zip não menciona: continuam exatamente como estão.")
    item(doc, "Não sobrescreve um áudio novo que já esteja aguardando publicação naquele AudioCard (enviado pelo editor ou por outra importação): o arquivo fica em “Precisa de conferência” até esse áudio ser publicado ou descartado.")

    S("Como preencher: obrigatório e opcional")
    linhas = [
        ["Parte", "Obrigatória?", "Como fazer"],
        ["Arquivo .zip", "Sim", "Um .zip com os áudios. Só MP3: qualquer outro arquivo é deixado de lado e listado na análise, sem ser importado (as pastas e os arquivos que o sistema operacional acrescenta, como __MACOSX e .DS_Store, são deixados de lado e listados)"],
        ["Tema no nome do arquivo", "Sim", "O tema do AudioCard, com hífens ou sublinhados entre as palavras: insuficiencia-cardiaca_A.mp3"],
        ["Letra do áudio (_A ou -A)", "Não", "É o costume das suas entregas e é tirada do nome; o arquivo sem ela também é lido"],
        ["Especialidade antes do tema", "Não", "especialidade__tema_A.mp3 (dois sublinhados). Necessária só quando o mesmo tema existe em duas especialidades"],
        ["Pastas dentro do .zip", "Não", "Livres. Só desempatam o tema que existe em duas especialidades"],
        ["Tamanho", "—", "Cada MP3 com até 100 MB; até 400 arquivos por .zip. Acima disso, divida o .zip em partes"],
    ]
    qo.tabela(doc, linhas, negrito_cabecalho=True)

    S("O que acontece com cada arquivo")
    item(doc, "Novo: o AudioCard ainda não tem áudio publicado; o arquivo vira o primeiro áudio, na publicação.")
    item(doc, "Existente com alterações: o AudioCard tem áudio e o do arquivo é diferente; o novo fica guardado e o publicado continua valendo até você publicar.")
    item(doc, "Existente sem alterações: o áudio do arquivo é idêntico (byte a byte) ao publicado; nada é gravado.")
    item(doc, "Precisa de conferência: tema que não foi encontrado ou que existe em mais de um AudioCard, ou AudioCard que já tem um áudio aguardando publicação; você escolhe o AudioCard na tela ou deixa o arquivo de fora.")
    item(doc, "Erro: arquivo que não é MP3, vazio, danificado, com mais de 100 MB, sem tema ou duplicado no .zip; fica de fora e a análise diz o motivo.")
    P("Algo que a importação não reconhece nunca é descartado em silêncio: aparece listado na análise.")

    S("Ouvir, publicar e cancelar")
    item(doc, "Antes de enviar, cada arquivo pode ser ouvido ali mesmo, direto do .zip, ao lado do áudio publicado. Depois de enviado, o áudio guardado toca pelo painel da importação.")
    item(doc, "Publicar: cada áudio é copiado para a CDN com um nome novo e o AudioCard passa a apontar para ele; o endereço anterior fica no histórico do AudioCard. Só é publicado o áudio que esta importação guardou: se o áudio pendente foi trocado depois, aquele AudioCard fica de fora.")
    item(doc, "Cancelar a importação descarta só os áudios que ela guardou e que ninguém trocou depois. O que já foi publicado continua publicado, e o registro da importação é mantido.")
    item(doc, "Reimportar o mesmo .zip nunca é bloqueado: a tela avisa que ele já foi importado e mostra o que mudou desde então.")

    S("Individual e em lote")
    P("Individual é um .zip com um áudio só; em lote é um .zip com vários. O leitor é o mesmo: a modalidade escolhida na tela só confere se o .zip tem um áudio ou vários.")

    S("Versão das orientações")
    P(f"Estas orientações são da versão {TEMPLATE_VERSION} ({TEMPLATE_ID}). O .zip não carrega número de versão: o que vale é o nome dos arquivos, como descrito acima.")

    S("Nome de arquivo de cada AudioCard atual")
    P("Tabela gerada do conteúdo atual da plataforma em 13/12/2026: o nome de arquivo que identifica cada AudioCard sem precisar de conferência. A especialidade antes do tema é opcional.")
    linhas = [["Especialidade", "AudioCard (tema)", "Nome do arquivo"]]
    for l in sorted(lessons, key=lambda x: (x["specialty"].casefold(), x["label"].casefold())):
        linhas.append([l["specialty"], l["label"], f"{slug(l['label'])}_A.mp3"])
    qo.tabela(doc, linhas, negrito_cabecalho=True)
    return doc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dump", required=True)
    ap.add_argument("--saida", default=str(Path(__file__).resolve().parents[2] / "app" / "src" / "content" / "importacao"))
    a = ap.parse_args()
    lessons = json.loads(Path(a.dump).read_text(encoding="utf-8"))
    saida = Path(a.saida)
    saida.mkdir(parents=True, exist_ok=True)
    caminho = saida / "guia-audiocards-v1.docx"
    guia(lessons).save(str(caminho))
    print("  ", caminho.name, len(lessons), "AudioCards")


if __name__ == "__main__":
    main()
