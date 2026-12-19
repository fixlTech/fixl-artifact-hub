import os
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    browser=p.chromium.launch(**({'executable_path':os.environ['CHROMIUM_PATH']} if os.getenv('CHROMIUM_PATH') else {}),args=['--disable-dev-shm-usage'])
    context=browser.new_context(viewport={'width':1440,'height':1000})
    page=context.new_page()
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(os.getenv('FIXL_TEST_URL','http://127.0.0.1:5050'))
    button=page.get_by_role('button',name='Continue with Google')
    button.wait_for()
    assert button.is_disabled()
    page.screenshot(path='/tmp/fixl-v04-signin.png',full_page=True)
    page.get_by_role('button',name='Employee · Harish').click()
    page.get_by_role('heading',name='Good to see you, Harish.').wait_for()
    cs={c['name']:c for c in context.cookies()}
    assert cs['fixl_session']['httpOnly'] and cs['fixl_refresh']['httpOnly']
    assert cs['fixl_session']['value'].count('.')==2
    assert not page.evaluate("localStorage.getItem('fixl_session')")
    context.clear_cookies(name='fixl_session')
    page.reload()
    page.get_by_role('heading',name='Good to see you, Harish.').wait_for()
    assert any(c['name']=='fixl_session' for c in context.cookies())
    page.get_by_role('button',name='Sign out').click()
    page.get_by_role('heading',name='Sign in',exact=True).wait_for()
    assert not any(c['name'] in ['fixl_session','fixl_refresh'] for c in context.cookies())
    page.set_viewport_size({'width':390,'height':844})
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    assert not errors,errors
    print('V0.4 JWT cookie, automatic refresh, sign-out and unconfigured Google button UI PASS')
    browser.close()
