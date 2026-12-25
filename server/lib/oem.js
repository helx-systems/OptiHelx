import { t } from '../../locales/i18n.js';

// Servicios de fabricantes (Dell, HP, Lenovo, ASUS, Razer, Corsair) que se pueden frenar. Los ofrece Servicios.
const OEM_SIGNATURES = [
  // Dell
  { id: 'dell_supportassist', oem: 'Dell', name: 'Dell SupportAssist', serviceNames: ['supportassistagent', 'dellsupportassist', 'ddvdatacollector'], get desc() { return t('Telemetría y soporte en segundo plano de Dell.'); } },
  { id: 'dell_optimizer', oem: 'Dell', name: 'Dell Optimizer Core', serviceNames: ['delloptimizerservice', 'dellclientmanagement'], get desc() { return t('Servicio de telemetría y perfiles de Dell.'); } },
  // HP
  { id: 'hp_analytics', oem: 'HP', name: 'HP Analytics & Touchpoint', serviceNames: ['hptouchpointanalytics', 'hpanalyticsservice', 'hpapphelpercap'], get desc() { return t('Recolección de telemetría y diagnósticos de HP.'); } },
  { id: 'hp_network', oem: 'HP', name: 'HP Network Optimizer Cap', serviceNames: ['hpnetworkcap', 'hpcommrecovery'], get desc() { return t('Gestor de conectividad en segundo plano de HP.'); } },
  // Lenovo
  { id: 'lenovo_vantage', oem: 'Lenovo', name: 'Lenovo Vantage / System Interface', serviceNames: ['imcontrollerservice', 'lenovovantageservice'], get desc() { return t('Interfaz de telemetría y servicios de Lenovo.'); } },
  // ASUS
  { id: 'asus_armoury', oem: 'ASUS', name: 'ASUS Armoury Crate Services', serviceNames: ['armourycratecontrolinterface', 'asusroglslservice', 'asussoftwaremanager', 'asuslinknear'], get desc() { return t('Servicios de iluminación y telemetría de ASUS.'); } },
  // Razer
  { id: 'razer_synapse', oem: 'Razer', name: 'Razer Synapse Background Services', serviceNames: ['razersynapseservice', 'razercentralservice', 'razerchromastreaming'], get desc() { return t('Servicios de sincronización y telemetría de periféricos Razer.'); } },
  // Corsair
  { id: 'corsair_icue', oem: 'Corsair', name: 'Corsair iCUE Services', serviceNames: ['corsairservice', 'corsairgamingaudioconfigservice'], get desc() { return t('Controlador de iluminación y métricas de Corsair.'); } },
];

export function matchOemService(serviceName, displayName = '') {
  const sLower = serviceName.toLowerCase().replace(/[^a-z0-9]/g, '');
  const dLower = displayName.toLowerCase().replace(/[^a-z0-9]/g, '');

  for (const sig of OEM_SIGNATURES) {
    for (const name of sig.serviceNames) {
      const cleanName = name.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (sLower.includes(cleanName) || dLower.includes(cleanName)) {
        return sig;
      }
    }
  }
  return null;
}
