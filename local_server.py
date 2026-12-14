"""Local-only HTTP adapter. Never imports boto3 or loads AWS credentials."""
import argparse
import logging
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
from backend.app import Application, MAX_BODY, response
from backend.storage import SQLiteStore


def make_server(port=8000, db_path='.local/links.sqlite3'):
    app = Application(SQLiteStore(db_path), f'http://127.0.0.1:{port}')

    class Handler(BaseHTTPRequestHandler):
        timeout = 15

        def handle_request(self):
            lengths = self.headers.get_all('Content-Length', [])
            if 'Transfer-Encoding' in self.headers or len(lengths) > 1:
                return response(400, {'error': 'Use a single Content-Length header.'})
            value = lengths[0].strip() if lengths else '0'
            if not value.isascii() or not value.isdecimal():
                return response(400, {'error': 'Invalid Content-Length.'})
            digits = value.lstrip('0') or '0'
            if len(digits) > len(str(MAX_BODY)) or int(digits) > MAX_BODY:
                return response(413, {'error': 'Request body is too large.'})
            length = int(digits)
            raw = self.rfile.read(length)
            if len(raw) != length:
                return response(400, {'error': 'Incomplete request body.'})
            try:
                body = raw.decode('utf-8')
            except UnicodeError:
                return response(400, {'error': 'Use UTF-8 JSON.'})
            try:
                path = urlsplit(self.path).path
            except ValueError:
                return response(400, {'error': 'Invalid request path.'})
            return app.handle({'version': '2.0', 'rawPath': path,
                               'requestContext': {'http': {'method': self.command}},
                               'headers': dict(self.headers), 'body': body, 'isBase64Encoded': False})

        def dispatch(self):
            result = self.handle_request()
            data = result['body'].encode()
            self.send_response(result['statusCode'])
            for key, value in result['headers'].items():
                self.send_header(key, value)
            # Static HEAD responses omit the file body, so its size is unknown here.
            if self.command != 'HEAD':
                self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(data)

        do_GET = do_POST = do_HEAD = do_PUT = do_DELETE = do_OPTIONS = dispatch

        def log_message(self, format, *args):
            pass  # Application logs omit URLs and request bodies.

    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    app.base_url = f'http://127.0.0.1:{server.server_port}'
    return server


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8000)
    parser.add_argument('--db', default='.local/links.sqlite3')
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    server = make_server(args.port, args.db)
    print(f'Local app: http://127.0.0.1:{server.server_port} (SQLite; no AWS calls)', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
