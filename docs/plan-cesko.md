# Michal pro český trh: plán funkcí

Stav k 28. 11. 2026. Plán vychází z toho, co je dnes v kódu; u každé položky
je uvedeno, na který modul navazuje. Co stojí na vnější službě a nebylo
ověřeno, je vypsáno pod „Ověřit“.

## Výchozí stav

Mike vznikl pro americké a britské právníky a je to na něm vidět na čtyřech
místech:

- Judikaturu čte jen z CourtListeneru (soudy USA). České rozhodnutí asistent
  zná jen z paměti modelu nebo z webového vyhledávání, bez ověřeného citátu.
- Naskenované PDF nepřečte. `backend/src/lib/pdfText.ts` pozná stránky bez
  textové vrstvy a rozhraní uživatele vyzve, aby OCR udělal jinde.
- Katalog šablon (81 dokumentů od General Legal, Common Paper a Bonterms) a
  přednastavené sloupce tabulkové revize jsou psané pro americké smlouvy.
- Rozhraní je anglické. Čeština (Michal) je doplněk tohoto forku:
  `frontend/src/app/lib/i18n/`.

## Pořadí

Odhad pracnosti je hrubý: S jsou dny, M jeden až dva týdny, L měsíc a víc.

| # | Funkce | Pracnost | Závisí na |
| --- | --- | --- | --- |
| 1 | České právní zdroje v asistentovi | S, potom L | – |
| 2 | OCR česky | M | – |
| 3 | České šablony, playbooky a sloupce revizí | M (obsah píše advokát) | – |
| 4 | Dokončení češtiny | S až M | – |
| 5 | Rejstříky: ARES, ISIR, skuteční majitelé, katastr | M | – |
| 6 | Datové schránky: import zpráv ZFO | M | – |
| 7 | Lhůty | M | 6 (datum doručení) |
| 8 | České citace a jejich kontrola | M | 1 |
| 9 | Režim „jen EU“ pro modely | S až M | – |
| 10 | Napojení na Praetor, SingleCase, eVolio | M na systém | – |
| 11 | Slovenština | M | 4 |

Položky 1 až 3 dávají českému právníkovi důvod Michala otevřít: najde v něm
české právo, nahraje do něj sken a má z čeho začít. Položka 4 je dodělávka.
Položky 5 až 8 šetří práci, kterou dnes koncipient dělá ručně. Položka 9
rozhoduje o tom, jestli kancelář smí do Michala vložit klientský spis.

## 1. České právní zdroje v asistentovi

**Co.** Asistent vyhledá a ocituje rozhodnutí Nejvyššího soudu, Nejvyššího
správního soudu a Ústavního soudu, předpisy z e-Sbírky a unijní právo z
EUR-Lexu a judikatury SDEU. Citované rozhodnutí se otevře v bočním panelu a
citát se ověří proti jeho textu, jako dnes u CourtListeneru.

**Na co navazuje.** Konektory MCP (`docs/connectors.md`) a zdroje čtené od
poskytovatele (`backend/src/modules/source-documents/`, popis v
`docs/backend-architecture.md`, „Provider-backed source documents“). Stejnou
cestou je připojen Legal Data Hunter.

**Postup.**

1. Připojit server pro českou právní rešerši jako konektor. Má-li veřejnou
   adresu a OAuth s dynamickou registrací, stačí jeden řádek v
   `frontend/src/app/components/settings/connectorPresets.ts`. Jinak ho každý
   uživatel přidá přes „+ Custom“ s tokenem, bez změny kódu.
2. Napsat pro něj `SourceProvider`: které identifikátory dokumentů mu patří,
   jak se dokument načte pro panel a jak se ověřuje citát. Teprve tím se z
   výsledku nástroje stane ověřený zdroj v odpovědi.
3. Do systémového promptu doplnit, kdy má asistent hledat v českých zdrojích
   (obdoba `COURTLISTENER_SYSTEM_PROMPT`).

**Ověřit.** Kde server běží a jak se k němu přihlašuje víc uživatelů; licenční
podmínky jednotlivých databází pro použití v komerční službě.

## 2. OCR česky

**Co.** Sken se po nahrání převede na text a asistent ho čte jako jiný
dokument. Rozsudky s razítkem, starší smlouvy a podání od protistrany chodí
jako obrázek ve formátu PDF.

**Na co navazuje.** Zpracování nahraných souborů v
`backend/src/lib/extraction/` a počítadlo stránek bez textové vrstvy
(`textless_page_count`), podle kterého se dnes zobrazuje varování
(`frontend/src/app/lib/textLayerWarning.ts`).

**Postup.** Tesseract s českým modelem spuštěný v témže odděleném procesu
jako parser. Dokument tak neopustí server, což je u spisů pod mlčenlivostí
podmínka. Rozpoznaný text se uloží vedle originálu; originál se nemění.

**Ověřit.** Kvalita na razítkách, tabulkách a rukopisných poznámkách; paměť
a doba zpracování u spisu o stovkách stran (parser má pevný paměťový limit).

## 3. České šablony, playbooky a sloupce revizí

**Co.** Vzory podle českého práva (dohoda o mlčenlivosti, smlouva o dílo,
nájem prostoru sloužícího podnikání, smlouva o převodu podílu, zpracovatelská
smlouva podle čl. 28 GDPR, pracovní smlouva), k nim playbooky pro revizi a
české sloupce tabulkové revize: smluvní strany a IČO, rozhodné právo, smluvní
pokuta, výpovědní doba, omezení náhrady škody, započtení, promlčení.

**Na co navazuje.** Katalog přednastavených šablon
(`docs/preset-templates.md`), playbooky (`docs/playbooks.md`) a
`frontend/src/app/components/tabular/columnPresets.ts`. Seznam jurisdikcí
playbooků má dnes členění jen pro Spojené království, USA a Kanadu
(`playbookJurisdictions.ts`).

**Postup.** Obsah napíše nebo zreviduje advokát; kód ho jen rozdává. Šablony
přibudou jako další složka katalogu, sloupce jako druhá sada vybraná podle
jazyka rozhraní nebo jurisdikce projektu.

**Ověřit.** Kdo ponese odpovědnost za aktuálnost vzorů po novelách.

## 4. Dokončení češtiny

Slovník rozhraní je úplný a hlídá ho test
(`frontend/src/app/lib/i18n/dictionary.test.ts`). Anglicky zůstává:

- **E-maily z přihlašování** (potvrzení účtu, obnova hesla, pozvánka). Posílá
  je GoTrue ze svých výchozích šablon; české znění se nastavuje proměnnými
  `GOTRUE_MAILER_SUBJECTS_*` a `GOTRUE_MAILER_TEMPLATES_*` v nasazení.
- **Doplněk pro Word.** Má vlastní texty ve `word-addin/src`. Překladač
  stránky (`domTranslator.ts`) je bez závislostí na Next.js, takže ho lze
  přesunout do `packages/client` a použít i tam.
- **Volba jazyka před přihlášením.** Jazyk se přepíná v Nastavení → Vzhled.
  Přihlašovací stránka přepínač nemá a výchozí jazyk se neřídí prohlížečem.
- **Oznámení uvnitř odpovědi** („Stopped after N tool-call rounds…“). Ukládá
  se jako součást odpovědi, takže ho slovník záměrně nepřekládá; musel by ho
  česky napsat už server podle jazyka odpovědí.

## 5. Rejstříky

**Co.** Asistent podle IČO nebo názvu zjistí, kdo za společnost jedná a jak,
zda není v insolvenci a kdo je skutečný majitel. V tabulkové revizi z toho
vznikne sloupec „odpovídá označení strany zápisu v obchodním rejstříku“ a u
nemovitostí kontrola listu vlastnictví.

**Na co navazuje.** Nástroje asistenta
(`backend/src/modules/chat/engine/tools/`) nebo samostatný server MCP, který
pak poslouží i mimo Michala.

**Ověřit.** Podmínky a limity rozhraní ARES, ISIR a evidence skutečných
majitelů; dálkový přístup do katastru je placený a vázaný na účet u ČÚZK.

## 6. Datové schránky

**Co.** Zpráva z datové schránky (soubor ZFO) se nahraje jako dokument:
průvodní údaje, přílohy a doručenka s datem dodání a doručení.

**Na co navazuje.** Import e-mailů (`backend/src/lib/emailFile.ts`,
`emailDocument.ts`), který ze zprávy a příloh skládá jeden dokument. ZFO je
podepsaná obálka s XML a přílohami, takže přibude jeden čtecí modul a typ
dokumentu.

**Ověřit.** Přesný formát ZFO u zpráv a u doručenek a knihovnu, která ověří
podpis a časové razítko.

## 7. Lhůty

**Co.** Nástroj spočítá konec lhůty z data doručení, délky a druhu lhůty,
se sobotami, nedělemi a českými svátky, a u datové schránky s fikcí doručení
desátým dnem. Vypíše výpočet po krocích, aby ho advokát zkontroloval.

**Na co navazuje.** Nový nástroj asistenta. Počítat musí kód, ne model:
jazykový model se v datech plete a chyba ve lhůtě znamená zmeškání.

**Ověřit.** Pravidla pro jednotlivé procesní předpisy (o. s. ř., s. ř. s.,
správní řád, trestní řád) s advokátem; nástroj musí u každého výsledku uvést,
podle kterého ustanovení počítal.

**Stav (4. 12. 2026).** Nástroj asistenta `calculate_czech_deadline`
(`backend/src/lib/czechDeadlines.ts`) počítá lhůty ve dnech, týdnech,
měsících a letech podle o. s. ř. a obdobných předpisů i podle § 33 d. ř.,
posouvá konec ze dne pracovního klidu a počítá fikci doručení do datové
schránky i poštou. Ke každému kroku uvádí ustanovení. Pravidla a kontrolní
případy převzal z dovednosti `cz-lhuty` projektu LAWOSS (MIT). Chybí
schválení pravidel advokátem, zápis lhůty do kalendáře a doklad výpočtu,
na který by se odpověď musela odkázat (vzor LegalWork).

## 8. České citace a jejich kontrola

**Co.** Asistent cituje ve tvaru, který české soudy a časopisy čekají
(spisová značka, ECLI, „§ 2235 odst. 1 o. z.“), a u citovaného ustanovení
ověří, že v účinném znění existuje.

**Na co navazuje.** Ověřování citátů proti zdroji (`verifyCitations`,
`backend/src/modules/chat/engine/citeSources.ts`) a zdroje z položky 1.

## 9. Režim „jen EU“ pro modely

**Co.** Vlastník organizace zapne, že se smí použít jen poskytovatel, který
zpracovává data v EU. Výběr modelu ostatní skryje a u každého modelu ukáže,
kde běží.

**Na co navazuje.** Klíče a směrování poskytovatelů v nastavení organizace:
Amazon Bedrock má volbu regionu, Google Vertex AI umístění, Azure vlastní
koncový bod (`frontend/src/app/components/settings/ByokProviderModal.tsx`,
`backend/src/lib/llm/providers.ts`).

**Ověřit.** Stanovisko České advokátní komory k využití AI a smluvní podmínky
jednotlivých poskytovatelů (uchovávání dat, trénování). Předplatné Claude
připojené přes Claude Code do tohoto režimu nepatří, dokud nebude jasné, kde
Anthropic požadavky zpracovává.

## 10. Kancelářské systémy

**Co.** Michal čte spis a zapisuje výkaz práce do systému, ve kterém ho
kancelář vede: Praetor, SingleCase, eVolio.

**Na co navazuje.** Konektory MCP se schvalováním zápisů
(`docs/connectors.md`, „Ask for permission for write actions“).

**Ověřit.** Zda tyto systémy nabízejí API a za jakých podmínek.

## 11. Slovenština

Druhý slovník (`sk.json`) vedle českého a další položka v
`INTERFACE_LANGUAGE_OPTIONS`; mechanismus i test úplnosti už existují. Smysl
to dává až s položkou 1 pro slovenské zdroje (Slov-Lex, rozhodnutí
slovenských soudů).
