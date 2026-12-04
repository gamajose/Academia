# Regras do Projeto Academia

## Fluxo Obrigatório de Git, Versionamento e PR

Sempre que fizer qualquer alteração no projeto:
1. **Sempre usar branch dedicada** (`feat/...`, `fix/...`, `chore/...`) — nunca commitar direto na `main`.
2. **Sempre versionar**: incrementar versão semântica em `VERSION` e `apps/api/package.json` e registrar a entrada correspondente em `CHANGELOG.txt`.
3. **Sempre abrir Pull Request (PR)** da branch para `main` no GitHub.
4. **Sempre fazer merge via PR para `main`** após testes/validações passarem, atualizar a `main` local e publicar a tag (`vX.Y.Z`).
5. **Nunca commitar segredos locais** (`.env`, `HEADLAMP_TOKEN.txt`, `k8s/00-namespace-secrets.yaml`, chaves de API ou tokens).
