// Dev-only harness: mounts unchanged production portal layout/context against the owned HTTP server.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserRouter,Routes,Route} from 'react-router-dom';
import {PlatformLayout} from '@/components/layout/platform-layout';
import {TeamSwitcher} from '@/features/tenant/components/team-switcher';
import {useTenantContext} from '@/features/tenant/tenant-context';
import {useAuthStore} from '@/stores/auth-store';
import i18n from '@/i18n';
import '@/globals.css';
import '@/styles/raytone-api-platform.css';
function Proof(){const {currentTenant,loading,error}=useTenantContext();return <main><h1>本地真实门户组件回归</h1><TeamSwitcher/><p>{error}</p><pre data-testid="current-subject">{loading?'loading':JSON.stringify(currentTenant)}</pre></main>;}
async function start(){if(!['127.0.0.1','localhost'].includes(location.hostname))throw Error('owned localhost only');await i18n.changeLanguage('zh');const res=await fetch('/api/user/profile',{credentials:'include'});if(!res.ok)throw Error('owned session required');useAuthStore.setState({user:(await res.json()).data,loading:false});createRoot(document.getElementById('root')!).render(<BrowserRouter><Routes><Route element={<PlatformLayout/>}><Route path="*" element={<Proof/>}/></Route></Routes></BrowserRouter>);}
void start();
