"""Exercise the real local HTTP adapter without following external destinations."""
import json
import threading
from http.client import HTTPConnection
from socket import SHUT_WR

import pytest

from local_server import make_server


@pytest.fixture
def client(tmp_path):
    with make_server(0, tmp_path / 'http.sqlite3') as server:
        worker = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
        worker.start()
        connection = HTTPConnection('127.0.0.1', server.server_port, timeout=5)
        try:
            yield connection
        finally:
            connection.close()
            server.shutdown()
            worker.join(timeout=5)


def test_real_http_round_trip(client):
    client.request('GET', '/')
    result = client.getresponse()
    assert result.status == 200
    html = result.read()
    assert b'Small Link' in html
    client.request('HEAD', '/')
    result = client.getresponse()
    assert result.status == 200
    assert result.getheader('Content-Length') in (None, str(len(html)))
    assert result.read() == b''

    client.request('POST', '/api/links', json.dumps({'url': 'https://example.com/hello'}), {'Content-Type': 'application/json'})
    result = client.getresponse()
    assert result.status == 201
    item = json.loads(result.read())
    for method in ('HEAD', 'GET'):
        client.request(method, '/r/' + item['code'])
        result = client.getresponse()
        assert result.status == 302
        assert result.getheader('Location') == 'https://example.com/hello'
        assert result.read() == b''
    client.request('GET', '/api/links/' + item['code'])
    result = client.getresponse()
    assert json.loads(result.read())['visits'] == 1


@pytest.mark.parametrize('headers, expected', [
    ([('Content-Length', '1_0')], 400),
    ([('Content-Length', '0'), ('Content-Length', '1')], 400),
    ([('Transfer-Encoding', 'chunked')], 400),
    ([('Content-Length', '4097')], 413),
])
def test_invalid_framing(client, headers, expected):
    client.putrequest('POST', '/api/links')
    for name, value in headers:
        client.putheader(name, value)
    client.endheaders()
    client.sock.shutdown(SHUT_WR)
    assert client.getresponse().status == expected


def test_incomplete_request_does_not_create_link(client):
    body = b'{"url":"https://example.com/"}'
    client.request('POST', '/api/links', body, {
        'Content-Type': 'application/json', 'Content-Length': str(len(body) + 1),
    })
    client.sock.shutdown(SHUT_WR)
    assert client.getresponse().status == 400
