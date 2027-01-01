# Midnight APX

Assistente pessoal por voz para Windows. Você diz a palavra de ativação, faz um pedido e ele age no computador e nos navegadores.

**[Baixar o instalador](https://github.com/pedroromeiro/Midnight-PC-Controller/releases/latest)** (Windows 64 bits)

![Pedido por voz: o Midnight abre o Spotify e toca a música pedida](docs/imagens/demo-spotify.gif)

## Veja funcionando

As gravações abaixo mostram o programa atendendo pedidos feitos por voz, sem aceleração. A legenda no topo mostra o que foi dito.

| | |
| --- | --- |
| **Ver as horas**<br>![Pergunta das horas respondida por voz](docs/imagens/demo-horas.gif) | **Vídeo no YouTube**<br>![O Midnight abre o YouTube e coloca um vídeo](docs/imagens/demo-youtube.gif) |
| **Conta na calculadora**<br>![O Midnight abre a calculadora e faz a conta](docs/imagens/demo-calculadora.gif) | **Configurações do Windows**<br>![O Midnight abre as configurações de Bluetooth](docs/imagens/demo-configuracoes.gif) |
| **Lembrete**<br>![O Midnight agenda um lembrete para dali a uma hora](docs/imagens/demo-lembrete.gif) | |

### Painel aberto

Mostra a conversa, tudo o que ele fez no computador, as conexões e o estado da máquina.

![Painel com a conversa e a lista de ações](docs/imagens/painel-conversa.png)

### Núcleo recolhido

Fica na frente dos outros programas, em qualquer canto da tela, e muda de cor conforme o que está fazendo.

![Núcleo recolhido ouvindo, pensando, agindo e falando](docs/imagens/nucleo-estados.png)

### Configurações

![Aba Inteligência das configurações](docs/imagens/configuracoes.png)

## Instalar

1. Abra o `Midnight-APX-Instalador-<versão>.exe` e siga o assistente. Não precisa de administrador.
   O programa não tem assinatura digital, então o Windows pode avisar que o aplicativo é desconhecido. Clique em **Mais informações** e em **Executar assim mesmo**.
2. Na primeira abertura, escolha o provedor de inteligência e cole a sua chave. A lista de modelos aparece sozinha.
3. Em **Transcrição**, escolha o serviço que vai entender a sua voz e clique em **Testar**. Algumas chaves servem para os dois.
4. Em **Voz**, escolha a voz das respostas. A do Windows é grátis e não precisa de chave.
5. Em **Navegadores**, instale a extensão em todos os que você usa. **Não pule este passo**: sem ela, o Midnight não lê nem usa os sites direito. Os navegadores exigem que você mesmo confirme, uma vez em cada um.

Para remover, use **Configurações do Windows > Aplicativos > Aplicativos instalados**. O desinstalador pergunta se você também quer apagar as chaves e as conversas. A extensão é removida em `chrome://extensions`.

## Usar

| Ação | Como |
| --- | --- |
| Falar | Diga a palavra de ativação ou aperte `Ctrl+Alt+J` |
| Abrir ou recolher o painel | `Ctrl+Alt+H` |
| Parar tudo | `Ctrl+Alt+X` |
| Mover o núcleo recolhido | Arraste para qualquer lugar da tela |
| Mudar o tamanho do painel | Arraste uma borda ou um canto |
| Maximizar ou restaurar | Botão no topo ou dois cliques na barra |

Pedidos comuns não passam pela IA e acontecem na hora: ver as horas, mudar o volume, pausar ou trocar a música, abrir programas, pastas e sites, pesquisar no Google ou no YouTube e tocar algo no Spotify. O que ele não reconhecer por inteiro segue para a IA. Para desligar, use **Inteligência > Atalhos sem IA**. No mesmo lugar, **Raciocínio** define quanto o modelo pensa antes de agir.

Os atalhos, a palavra e quase todo o resto mudam na engrenagem do painel. Em **Geral** você exporta e importa as configurações.

Lembretes só disparam com o programa aberto. Ele continua na bandeja quando você oculta o painel.

## Atualizar

Na aba **Update**, clique em **Procurar e atualizar**: o Midnight busca a versão nova no GitHub, baixa, instala e abre de novo. Com **Atualizar sozinho** ligado, ele faz isso quando você fecha o programa ou quando ninguém usa o computador por 5 minutos.

As versões até a 1.0.1 não têm essa aba. Nelas, abra o instalador novo por cima, uma vez.

## Privacidade e segurança

- A palavra de ativação é reconhecida no próprio computador. O áudio só vai para o serviço de transcrição depois dela.
- As chaves ficam criptografadas pela sua conta do Windows, em `%APPDATA%\Midnight APX`.
- Por padrão ele age sem pedir confirmação, com as mesmas permissões que você tem no Windows. Para mudar, use **Inteligência > Autonomia**.

## Desenvolver

Precisa do Node.js 22 ou mais novo, no Windows.

```powershell
npm install
npm run vendor   # baixa e compila os programas que vão dentro do instalador
npm start
npm test
npm run dist     # gera o instalador em dist/
npm run export-settings   # salva em Documentos as suas configurações, com as chaves legíveis
```

Uma versão no GitHub só chega pela aba **Update** se tiver os três arquivos de `dist/`: o `.exe`, o `.exe.blockmap` e o `latest.yml`. A marca (tag) precisa ser `v` mais a versão do `package.json`.

O arquivo do `export-settings` é só seu. Não coloque em repositórios nem mande para outras pessoas.

| Pasta | Conteúdo |
| --- | --- |
| `src/main` | Janela, configurações, voz e ligação com o motor de IA |
| `src/renderer` | Interface |
| `agent` | Instruções do assistente |
| `mcp` | Ferramentas que a IA usa no Windows e nos navegadores |
| `native` | Programa em C# que lê e controla as janelas, compilado com o compilador do próprio Windows |
| `extension` | Extensão dos navegadores |
| `models` | Detectores de palavra de ativação e de fala |

Os créditos e as licenças do que vai embutido estão em [THIRD_PARTY.md](THIRD_PARTY.md) e na pasta `licenses`.
