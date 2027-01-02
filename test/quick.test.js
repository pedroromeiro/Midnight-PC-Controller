import assert from "node:assert/strict";
import { test } from "node:test";
import { findElements, parseElements } from "../mcp/match.mjs";
import { QuickActions, understand } from "../src/main/quick.js";

const ask = (sentence) => understand(sentence, "Jarvis");

test("entende pedidos comuns ditos de vários jeitos", () => {
  for (const [sentence, expected] of [
    ["Que horas são?", { kind: "time" }],
    ["Jarvis, que horas são?", { kind: "time" }],
    ["Que dia é hoje?", { kind: "date" }],
    ["abaixa um pouco o volume", { kind: "volume", change: -10 }],
    ["Aumenta o volume, por favor.", { kind: "volume", change: 10 }],
    ["coloca o volume em 30%", { kind: "volume", set: 30 }],
    ["bota o som no máximo", { kind: "volume", set: 100 }],
    ["muta o som", { kind: "volume", mute: true }],
    ["pausa a música", { kind: "media", want: "pause" }],
    ["continua a música", { kind: "media", want: "play" }],
    ["próxima música", { kind: "media", want: "next" }],
    ["entra no github.com", { kind: "site", name: "github.com", url: "https://github.com" }],
    ["Toca Adele Easy On Me no Spotify do Windows", { kind: "spotify", query: "Adele Easy On Me" }],
    ["toca Evidências, do Chitãozinho e Xororó, no Spotify", { kind: "spotify", query: "Evidências do Chitãozinho e Xororó" }],
    ["pesquisa por lo-fi para estudar no YouTube", { kind: "search", where: "youtube", query: "lo-fi para estudar" }],
    ["manda uma mensagem no WhatsApp para o Stalin dizendo bom dia", { kind: "whatsapp", to: "Stalin", message: "bom dia" }],
    ["envia uma mensagem para a Maria no WhatsApp dizendo que chegou", { kind: "whatsapp", to: "Maria", message: "que chegou" }],
    ["Vá até o WhatsApp, encontre o contato Stalin e mande a seguinte mensagem. boiola", { kind: "whatsapp", to: "Stalin", message: "boiola" }],
  ]) {
    assert.deepEqual(ask(sentence), expected, sentence);
  }
});

test("deixa para a IA o que tem mais de uma ordem, é dúvida ou exige escolha", () => {
  for (const sentence of [
    "abre a calculadora e calcula 48 vezes 37 nela",
    "pesquisa no YouTube por lo-fi para estudar e abre o primeiro vídeo",
    "entra na Wikipédia, procura Viçosa",
    "pesquisa no Google qual a altura do Everest",
    "toca minha playlist de rock no Spotify",
    "toca Adele",
    "não abaixa o volume",
    "por que o volume está baixo?",
    "que horas são em Tóquio?",
    "me lembra de pausar a música às dez",
    "para",
    "",
  ]) {
    assert.equal(ask(sentence), null, sentence);
  }
});

test("abre o programa instalado, ou o site quando não há programa", async () => {
  const asked = [];
  const pages = [];
  const quick = new QuickActions({
    hands: {
      ask: async (command, args) => {
        if (command === "apps") return ["Calculadora", "WhatsApp"];
        asked.push([command, args]);
        return command === "media" ? "already" : { complete: true, title: "" };
      },
      cancel: () => {},
    },
    browse: async (url) => pages.push(url),
  });
  await quick.prepare();
  const run = async (sentence) => {
    const request = quick.understand(sentence);
    return request && quick.run(request);
  };

  await run("abre a calculadora");
  await run("abre o WhatsApp");
  assert.deepEqual(asked.map(([, args]) => args.steps[0].open), ["Calculadora", "WhatsApp"]);
  await run("abre o YouTube");
  await run("abre o site do WhatsApp");
  assert.deepEqual(pages, ["https://www.youtube.com", "https://web.whatsapp.com"]);
  assert.equal(await run("abre o último arquivo que eu baixei"), null);
  assert.equal(await run("toca Adele no Spotify"), null, "sem o Spotify instalado");

  asked.length = 0;
  assert.equal(await run("pausa a música"), "Já está pausado.");
  assert.deepEqual(asked, [["media", { want: "pause" }]]);
});

test("acha elementos da página pelo nome, sem acentos, ou pelo endereço", () => {
  const elements = parseElements(
    ['Página: Loja', '[0:1] busca "Pesquisar"', '[0:2] link "Início" (/)', '[0:3] link "Vídeo "um"" (/watch?v=1)', '[0:4] botão "Início rápido"', '[0:5] botão "Enviar" (desativado)'].join("\n"),
  );
  const refs = (...args) => findElements(elements, ...args).map(({ ref }) => ref);
  assert.equal(elements.length, 5);
  assert.deepEqual(refs("inicio"), ["0:2", "0:4"]);
  assert.deepEqual(refs("/watch"), ["0:3"]);
  assert.deepEqual(refs("pesquisar", { field: true }), ["0:1"]);
  assert.deepEqual(refs("enviar"), [], "não clica no que está desativado");
});
