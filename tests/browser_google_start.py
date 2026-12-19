"""Run against local demo with mocked Google client settings, never a live account."""
import os
from urllib.parse import urlparse,parse_qs
from playwright.sync_api import sync_playwright,expect
with sync_playwright() as p:
    browser=p.chromium.launch(**({'executable_path':os.environ['CHROMIUM_PATH']} if os.getenv('CHROMIUM_PATH') else {}),args=['--disable-dev-shm-usage'])
    page=browser.new_page()
    redirects=[]
    def stop_at_google(route):
        response=route.fetch(max_redirects=0)
        assert response.status==302
        redirects.append(response.headers['location'])
        route.fulfill(status=200,content_type='text/html',body='<h1>Mock Google authorization</h1>')
    # Verify the real backend redirect, but don't navigate the real provider.
    page.route('**/api/auth/google/start',stop_at_google)
    page.goto(os.getenv('FIXL_TEST_URL','http://127.0.0.1:5050/'))
    button=page.get_by_role('button',name='Continue with Google')
    expect(button).to_be_enabled(timeout=10000)
    button.click()
    page.get_by_role('heading',name='Mock Google authorization').wait_for(timeout=10000)
    u=urlparse(redirects[0])
    assert u.hostname=='accounts.google.com'
    q=parse_qs(u.query)
    assert q['code_challenge_method']==['S256'] and q['response_type']==['code']
    assert q['state'][0] and q['nonce'][0]
    print('V0.4 configured Google button and backend redirect initiation PASS (provider page mocked)')
    browser.close()
