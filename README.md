# Мастер-промпт для мультиплатформенного аналога Rave (Web + Telegram Mini App)

Основной рабочий промпт для подачи в AI coding-агентов (Antigravity, Claude Code, Cursor, Codex) находится на английском языке в файле **`PROMPT_EN.md`**.

> При этом внутри самого создаваемого приложения промпт жёстко требует нативную двуязычность **English + Русский** (автоопределение из Telegram/браузера, переключение без перезагрузки, правильные склонения через `Intl.PluralRules` и нулевой «нейрослоп» в текстах на обоих языках).

## Как лучше запускать разработку по `PROMPT_EN.md`

1. **Проверьте блок `[QUICK CONFIG]`** в самом начале `PROMPT_EN.md` (название продукта, стартовые акценты, список видеосервисов, нейтральные транспорты чата).
2. **Запускайте по фазам (лучшее качество кода без заглушек):**
   > *«Read `PROMPT_EN.md` as the master system specification. Follow `[EXECUTION PLAN & VERIFICATION]` strictly phase by phase. Start with Phase 1 and Phase 2, verify compilation and UI, then pause for review before Phase 3.»*
3. **Расширение списка видеосервисов:**
   Любой новый сервис (SoundCloud, Dailymotion, PeerTube, Kinescope, Kodik и т. д.) добавляется одной папкой в `src/providers/<id>/` по шаблону `vimeo`/`okru` и одной строкой в `src/providers/registry.ts` без правок ядра синхронизации и интерфейса.
