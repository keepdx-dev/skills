# Sites and menus

A site is a customer-facing shell composed from:

- one **site-owned menu** with immutable versions;
- one built-in layout template (`sidebar` or `top`);
- pages reported by published apps.

A menu item that opens an app page stores only `{ appId, pageKey, path, label }`.
Never invent a `pageKey`; read the pages reported by the app's current published version.

## 1. Inspect available app pages

```bash
keepdx app site-pages --app <appCodeOrId>
```

Example output:

```json
{
  "appId": "…",
  "version": "1.0.2",
  "runtimeVersion": 1,
  "pages": [
    { "key": "list", "title": "Orders", "path": "/orders", "capabilities": ["order.read"] }
  ]
}
```

If `pages` is empty, the app has not published a site page manifest. Do not guess page keys.

## 2. Create and configure a site

```bash
keepdx site create --code customer-portal --name "Customer Portal"
keepdx site configure customer-portal --name "Customer Portal" --template sidebar
```

Site configuration only changes name and template. It never changes the menu.

Use `--tenant-id <orgId>` on commands when the organization is not configured in the CLI context.

## 3. Save a menu version

Menus use a fixed two-level JSON structure. Groups contain page or link items;
a page item references an app page:

```json
{
  "version": 1,
  "items": [
    {
      "id": "orders",
      "type": "group",
      "label": "Orders",
      "children": [
        {
          "id": "order-list",
          "type": "page",
          "label": "Orders",
          "path": "/orders",
          "page": { "appId": "<appUuid>", "pageKey": "list" }
        }
      ]
    },
    {
      "id": "help",
      "type": "link",
      "label": "Docs",
      "url": "https://docs.keepdx.com/"
    }
  ]
}
```

Save it as a new immutable menu version:

```bash
keepdx site menu save customer-portal --file menu.json
# or
cat menu.json | keepdx site menu save customer-portal --file -
```

Saving does **not** change the site. The response contains:

- `currentRevisionId`: latest saved menu version;
- `draftMenuRevisionId`: version currently applied to the site draft;
- `publishedMenuRevisionId`: version currently live;
- `revisions`: version history.

Inspect the current state any time:

```bash
keepdx site menu get customer-portal
```

## 4. Apply and publish

```bash
keepdx site menu apply customer-portal --revision <revisionId>
keepdx site publish customer-portal
```

`apply` updates the site draft. `publish` only makes the current draft live.
A saved menu version is not used until it is applied and the site is published.

## Full flow

```bash
keepdx app site-pages --app my-app
keepdx site create --code my-portal --name "My Portal"
keepdx site configure my-portal --template sidebar
keepdx site menu save my-portal --file menu.json
keepdx site menu get my-portal          # copy currentRevisionId
keepdx site menu apply my-portal --revision <revisionId>
keepdx site publish my-portal
```

Pages and links outside the current menu are not valid routes. Page paths must be
absolute site paths, unique within the menu, and must not start with `/api` or `/_keepdx`.
