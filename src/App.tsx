import { HashRouter, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Icon } from './ui/Icon';
import { BackExitHint, goBack, ToastProvider } from './ui/kit';
import { useBackNavigate } from './ui/back';
import { HomeScreen } from './screens/Home';
import { ItemScreen, TruckScreen } from './screens/Truck';
import { ReceiveScreen, SaleScreen } from './screens/LineForms';
import { InvoiceDetailScreen, InvoicesScreen } from './screens/Invoices';
import { CompanyScreen, CustomerScreen, CustomersScreen } from './screens/People';
import { CollectScreen } from './screens/MoneyForms';
import { MoneyScreen, PayScreen, TransferScreen } from './screens/MoneyTracking';
import { NoticesScreen } from './screens/Notices';
import { useMoneyTracking } from './hooks/useMoneyTracking';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from './db/db';
import { noticeCounts } from './domain/notices';
import { SettingsScreen } from './screens/Settings';
import { CountScreen, OpeningScreen, OperationScreen, ReturnsScreen } from './screens/Stock';
import { useEffect } from 'react';
import { ReportsScreen } from './screens/Reports';
import { LockGate } from './ui/Lock';
import { startSyncLoop } from './sync/service';
import { AssistantBubble } from './screens/Assistant';
import { activeProfile, isViewOnly, switchProfile } from './db/profiles';

const FORM_ROUTES = ['/sale', '/receive', '/collect', '/transfer', '/pay', '/returns', '/count', '/opening', '/reports'];
/** Entry forms: closed in manager view (it shows another account's data, read-only). */
const ENTRY_ROUTES = ['/sale', '/receive', '/collect', '/transfer', '/pay', '/count', '/opening'];

/** Manager view: a strip on every screen says whose data this is, with the way back. */
function ViewOnlyBar() {
  const p = activeProfile();
  if (!p.viewOf) return null;
  return (
    <div className="viewbar" role="status">
      <Icon name="eye" small />
      <span className="grow">عرض فقط: حساب {p.viewOf.label}</span>
      {p.authFrom && <button className="chip" onClick={() => switchProfile(p.authFrom!)}>رجوع لحسابي</button>}
    </div>
  );
}

function ViewOnlyBlocked() {
  const nav = useNavigate();
  return (
    <div className="page anim" style={{ paddingTop: 40, gap: 14 }}>
      <h1 className="title" style={{ fontSize: 22 }}>هذا الحساب للعرض فقط</h1>
      <p className="sub" style={{ fontSize: 15, lineHeight: 1.7 }}>تشاهد بيانات {activeProfile().viewOf?.label} كما هي، ولا يمكن إضافة عمليات أو تعديلها من هنا.</p>
      <button className="btn btn-p" onClick={() => nav('/', { replace: true })}>الرئيسية</button>
    </div>
  );
}

function Shell() {
  const { pathname, search } = useLocation();
  const tracking = useMoneyTracking();
  const unsent = useLiveQuery(async () => noticeCounts(await db.operations.toArray()).recorded, []) ?? 0;
  const nav = useNavigate();
  useBackNavigate(() => {
    if (pathname === '/') return false;
    goBack(nav);
    return true;
  });
  const showNav = !FORM_ROUTES.includes(pathname) && !search.includes('done=1');
  const viewOnly = isViewOnly();
  return (
    <div className="app">
      <ViewOnlyBar />
      <main className="main">
        {viewOnly && ENTRY_ROUTES.includes(pathname) ? (
          <ViewOnlyBlocked />
        ) : (
        <Routes>
          <Route path="/" element={<HomeScreen />} />
          <Route path="/truck" element={<TruckScreen />} />
          <Route path="/truck/:id" element={<ItemScreen />} />
          <Route path="/receive" element={<ReceiveScreen />} />
          <Route path="/sale" element={<SaleScreen />} />
          <Route path="/invoices" element={<InvoicesScreen />} />
          <Route path="/invoices/:id" element={<InvoiceDetailScreen />} />
          <Route path="/customers" element={<CustomersScreen />} />
          <Route path="/customers/:id" element={<CustomerScreen />} />
          <Route path="/company" element={<CompanyScreen />} />
          <Route path="/money" element={tracking ? <MoneyScreen /> : <CompanyScreen />} />
          <Route path="/pay" element={<PayScreen />} />
          <Route path="/transfer" element={<TransferScreen />} />
          <Route path="/notices" element={<NoticesScreen />} />
          <Route path="/collect" element={<CollectScreen />} />
          <Route path="/returns" element={<ReturnsScreen />} />
          <Route path="/count" element={<CountScreen />} />
          <Route path="/opening" element={<OpeningScreen />} />
          <Route path="/op/:id" element={<OperationScreen />} />
          <Route path="/reports" element={<ReportsScreen />} />
          <Route path="/settings" element={<SettingsScreen />} />
          <Route path="*" element={<HomeScreen />} />
        </Routes>
        )}
      </main>
      {!viewOnly && <AssistantBubble />}
      {showNav && (
        <nav className="nav" aria-label="التنقل الرئيسي">
          <NavLink to="/" end>
            <Icon name="home" />
            الرئيسية
          </NavLink>
          <NavLink to="/truck">
            <Icon name="truck" />
            الشاحنة
          </NavLink>
          {viewOnly ? (
            <NavLink to="/invoices">
              <Icon name="file" />
              الفواتير
            </NavLink>
          ) : (
            <NavLink to="/sale" className="fab" aria-label="بيع جديد">
              <span className="c">
                <Icon name="plus" style={{ width: 30, height: 30, strokeWidth: 2.4 }} />
              </span>
              بيع جديد
            </NavLink>
          )}
          <NavLink to="/customers">
            <Icon name="users" />
            العملاء
          </NavLink>
          {tracking ? (
            <NavLink to="/money" style={{ position: 'relative' }}>
              <Icon name="wallet" />
              المال
              {unsent > 0 && (
                <span className="num" aria-label={`${unsent} إشعار لم يُرسل`} style={{ position: 'absolute', top: 2, left: '50%', marginLeft: -24, minWidth: 18, height: 18, borderRadius: 9, background: '#c0362c', color: '#fff', fontSize: 11, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 4px' }}>{unsent}</span>
              )}
            </NavLink>
          ) : (
            <NavLink to="/company">
              <Icon name="wallet" />
              الشركة
            </NavLink>
          )}
        </nav>
      )}
    </div>
  );
}

export default function App() {
  useEffect(() => startSyncLoop(), []);
  return (
    <ToastProvider>
      <BackExitHint />
      <LockGate>
        <HashRouter>
          <Shell />
        </HashRouter>
      </LockGate>
    </ToastProvider>
  );
}
