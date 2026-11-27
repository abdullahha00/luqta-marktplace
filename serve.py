from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class MarketplaceHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
    }


if __name__ == "__main__":
    print("Serving Luqta at http://localhost:8000")
    ThreadingHTTPServer(("localhost", 8000), MarketplaceHandler).serve_forever()
