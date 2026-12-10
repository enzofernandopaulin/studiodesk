# Validação do chat privado antes da publicação

Esta implementação permanece na branch `atualizacoes-para-banca`. **Não executar a migration no banco principal antes de preparar um backup e uma validação isolada.** A migration cria tabelas novas e não apaga `workspace_chat_messages`.

## Preparação

1. Faça um backup restaurável do projeto Supabase ou exporte `workspace_chat_messages` e `workspace_chat_read_cursors` para armazenamento privado. Confirme a contagem de linhas antes e depois.
2. Aplique `migrations/20261210_private_chat.sql` em um projeto de teste com o esquema atual. Rode `VERIFY-PRIVATE-CHAT.sql`: todas as seis tabelas devem ter RLS ativo e usuários autenticados não devem ter escrita direta; o bucket deve ser privado, limitado a 15 MB; Realtime deve conter mensagens e leituras.
3. Configure a preview da branch para usar esse projeto de teste. Use A e B no mesmo workspace e C em outro; opcionalmente D é um terceiro membro do workspace de A.

## Funcionalidade

1. Abra Comunicação → Conversas privadas em A. Selecionar B não deve criar linha em `chat_conversations`.
2. Envie texto. Deve existir uma conversa com exatamente A e B; outra mensagem não deve criar outra conversa.
3. Abra B em outro navegador. O texto chega sem recarga; B responde; o indicador de A muda para “Lida” depois que B abre a conversa.
4. Recarregue ambas as contas. Histórico, ordem, não lidas e paginação continuam corretos. Teste falha de rede e “Tentar novamente”: o mesmo envio não pode criar cópia.
5. Anexe JPG/PNG/WEBP e PDF/DOCX/XLSX/TXT de até 15 MB, no máximo cinco por mensagem. Confirme prévia e download. Um arquivo HTML renomeado `.pdf` deve ser recusado pelo servidor.
6. Edite uma mensagem de A; só o corpo e `edited_at` mudam. A exclui para todos e B vê “Mensagem excluída”; anexo não deve gerar nova URL. B exclui outra para si: A continua vendo a mensagem.
7. Verifique em celular: lista primeiro, conversa após seleção, botão voltar, campo acessível com teclado e menus pelo toque.

## Isolamento

1. D, mesmo sendo administrador, não pode consultar a conversa A–B, mensagens, leituras ou anexos se não participar.
2. C, de outro workspace, não pode enviar a A/B nem obter uma URL assinada para anexos.
3. Remova B da equipe no projeto de teste. B deve perder imediatamente a leitura e a emissão de novas URLs; uma URL já assinada expira em até 60 segundos.
4. Consulte as políticas usando as sessões autenticadas de A/B/C/D; o SQL Editor com papel `postgres` ignora RLS e **não comprova** isolamento por si só.

## Critérios de publicação

`npm ci`, `npm run lint`, `npm run build`, `npm audit --omit=dev --audit-level=high` e `node --test tests/chatFileValidation.test.mjs` verdes; backup restaurável; migration aplicada e verificada no teste; os cenários acima aprovados. Só então aplicar no banco principal e integrar a branch à `main`.
