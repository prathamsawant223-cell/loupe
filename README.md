# Loupe – image search with a serious viewer

    npm install
    cp .env.example .env   # add keys (optional)
    npm start              # http://localhost:3000

## Providers
| Provider | Key | Notes |
|---|---|---|
| Openverse | none | Openly licensed images; commercial filter works |
| Wikimedia Commons | none | Free media |
| Pixabay | PIXABAY_API_KEY (free) | Colour, orientation, newest |
| Brave Images | BRAVE_API_KEY (free tier) | Web-wide results, site: search, Adult tab |

Add a provider: copy an entry in `providers` in server.js and return the normalized item shape.

## Not included in this MVP
- Reverse image upload (needs a paid service such as Bing/TinEye/SerpApi). The camera button searches by filename keywords.
- Accounts + Supabase sync: favourites, collections, history live in browser localStorage. Port `ls/sv` to Supabase when you add login.
- File-size "Download": cross-origin images open/save via the browser; the licence is shown in the toast.
- Orientation, resolution, format filters on Brave results rely on metadata Brave returns; results missing it pass through.
- Adult tab: Brave only, requires 18+ confirmation, safe search Off, blurred thumbnails, minor/non-consent terms blocked server-side.
