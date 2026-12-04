---
trigger: always_on
description: Fluxo obrigatório de Git: branch dedicada, versionamento, Pull Request e merge para main.
---

# Regra Obrigatória de Versionamento e Git Flow

Sempre que fizer qualquer alteração de código ou configuração versionada no projeto:

1. **Nunca commitar diretamente na `main`**: crie sempre uma branch dedicada a partir da `main` atualizada (ex.: `feat/<descricao>`, `fix/<descricao>`, `chore/<descricao>`).
2. **Versionar toda alteração**:
   - Atualize a versão semântica em `VERSION` e `apps/api/package.json` (patch para correções, minor para novas funcionalidades).
   - Registre o resumo das mudanças no topo do `CHANGELOG.txt`.
3. **Validar antes de subir**: rode os testes (`npm test` / `node --check`) e confirme que nenhum segredo local (`.env`, tokens, chaves de API, `HEADLAMP_TOKEN.txt`, `k8s/00-namespace-secrets.yaml`) está incluído no commit.
4. **Subir branch e abrir Pull Request (PR)**: faça `git push -u origin <branch>` e abra um PR no GitHub apontando para `main`.
5. **Merge para `main` e tag**: após validação, faça o merge do PR para `main`, atualize a `main` local (`git checkout main && git pull`) e crie/envie a tag da versão (`vX.Y.Z`) quando houver incremento de versão.
