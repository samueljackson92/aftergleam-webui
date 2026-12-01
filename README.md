# Aftergleam WebUI

A static web page to view Aftergleam export files (for example `aftergleam-2026-11-30.json`).

## Start the viewer

Serve the folder with a static web server:

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>. You can also put the folder on any static host (for example GitHub Pages).

## Load an export

1. Click **Upload export…**, or drop the file on the page.
2. The page merges each new export with the earlier ones. The newest export sets the signals of each paper.
3. The page keeps all data in the browser (`localStorage`). It does not send your export to a server.

## Metadata

The page gets titles, abstracts, authors and dates as follows:

- arXiv IDs: from DataCite (`api.datacite.org`), which holds arXiv's DOI records (`10.48550/arXiv.<id>`). The arXiv API does not allow browser requests (no CORS headers), so the page cannot use it directly. If DataCite does not have the paper yet, the page uses the Hugging Face papers API.
- DOIs (bioRxiv, chemRxiv and others): from Crossref (`api.crossref.org`).

The page keeps the metadata in the browser. Click **Retry metadata** to fetch again the papers that failed.

## Sort and filter

- **Most recently added**: the export does not record a time for each reaction. The page uses the time of the first export that contains the paper, then the position of the paper in that export. A later position counts as more recent.
- **Newest paper**: uses the submission date of the paper.
- **Hide disliked** is on by default. Clear it to show disliked papers.
- Filters: saved, liked, disliked, opened, dwelled, read pages, downloaded, shared. Select "any" or "all" to set how the filters combine.
- Source filter: arXiv, bioRxiv, chemRxiv, and other sources.
- Search: matches the title, abstract, authors, categories and ID.
