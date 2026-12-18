import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, 'the page must still contain its search script');

function element() {
    return {
        value: '',
        textContent: '',
        children: [],
        classList: { add() {} },
        set innerHTML(value) {
            this.children = [];
            this.html = value;
        },
        appendChild(child) { this.children.push(child); },
    };
}

function page(items = []) {
    const nodes = new Map();
    const requests = [];
    const get = id => {
        if (!nodes.has(id)) nodes.set(id, element());
        return nodes.get(id);
    };
    const context = vm.createContext({
        URL,
        URLSearchParams,
        console,
        document: { getElementById: get, createElement: element },
        fetch: async url => {
            requests.push(new URL(url));
            return { json: async () => ({ items }) };
        },
    });
    vm.runInContext(script, context);
    assert.equal(requests.length, 0, 'loading the page must not fetch');
    function search(location, repositories, followers) {
        get('location').value = location;
        get('repositories').value = repositories;
        get('followers').value = followers;
        vm.runInContext('searchUsers()', context);
    }
    return { get, search, requests };
}

test('preserves punctuation and Unicode in one manually triggered query', async () => {
    const p = page([{
        login: 'example-user',
        html_url: 'https://github.com/example-user',
        avatar_url: 'https://example.test/avatar.png',
    }]);
    p.search("  São+Paulo & 東京 #1, 50% d'Azur  ", '1', '1');

    assert.equal(p.requests.length, 1);
    const [url] = p.requests;
    assert.equal(url.origin, 'https://api.github.com');
    assert.equal(url.pathname, '/search/users');
    assert.equal(url.hash, '');
    assert.deepEqual([...url.searchParams.keys()].sort(), ['order', 'per_page', 'q', 'sort']);
    assert.equal(url.searchParams.get('q'), "location:\"São+Paulo & 東京 #1, 50% d'Azur\" repos:>=1 followers:>=1");
    assert.equal(url.searchParams.get('sort'), 'followers');
    assert.equal(url.searchParams.get('order'), 'desc');
    assert.equal(url.searchParams.get('per_page'), '30');

    await setImmediate();
    const [row] = p.get('user-list').children;
    assert.equal(row.children[0].src, 'https://example.test/avatar.png');
    assert.equal(row.children[1].href, 'https://github.com/example-user');
    assert.equal(row.children[1].textContent, 'example-user');
});

test('rejects invalid input with field feedback and without fetching', () => {
    const p = page();
    for (const location of ['', '  ', 'quote " here', 'a\\b', 'a\u0000b', 'a\u0085b', 'Delhi\t']) {
        p.search(location, '1', '1');
        assert.equal(p.requests.length, 0, JSON.stringify(location));
        assert.notEqual(p.get('location-error').textContent, '');
    }
    for (const count of ['', '0', '-1', '1.5', '1e2', '0x11', 'Infinity', '9007199254740992']) {
        for (const field of ['repositories', 'followers']) {
            p.search('Mumbai', field === 'repositories' ? count : '1', field === 'followers' ? count : '1');
            assert.equal(p.requests.length, 0, field + ': ' + count);
            assert.notEqual(p.get(field + '-error').textContent, '');
        }
    }
});

test('clears each corrected error and accepts positive decimal boundaries', async () => {
    const p = page();
    p.search('', '', '');
    assert.equal(p.requests.length, 0);
    for (const field of ['location', 'repositories', 'followers']) {
        assert.notEqual(p.get(field + '-error').textContent, '');
    }
    p.search('  New York  ', '0002', '');
    assert.equal(p.requests.length, 0);
    assert.equal(p.get('location-error').textContent, '');
    assert.equal(p.get('repositories-error').textContent, '');
    assert.notEqual(p.get('followers-error').textContent, '');

    p.search('New York', '0002', '9007199254740991');
    assert.equal(p.requests.length, 1);
    assert.equal(p.requests[0].searchParams.get('q'), 'location:"New York" repos:>=2 followers:>=9007199254740991');
    for (const field of ['location', 'repositories', 'followers']) {
        assert.equal(p.get(field + '-error').textContent, '');
    }
    await setImmediate();
    assert.equal(p.get('user-list').children.length, 0);
});
