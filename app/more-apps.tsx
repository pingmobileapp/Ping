import Constants from 'expo-constants';
import { Stack, router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Image, Linking, Platform, Pressable, ScrollView, Text, useColorScheme, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

/**
 * "More from HiveBuilt": the other HiveBuilt apps, with store links.
 * The list comes from https://hivebuilt.dev/apps.json, so a new app or a new Google Play
 * link shows up in every app without a new build; the copy below is used when offline.
 * Shared file: the same copy is in every HiveBuilt app (edit all of them together).
 */
type HiveApp = { id: string; name: string; pitch: string; icon: string; ios: string | null; android: string | null };

const LIST_URL = 'https://hivebuilt.dev/apps.json';
const FALLBACK: HiveApp[] = [
  {
    "id": "com.pingmobileapp.ping",
    "name": "Ping",
    "pitch": "Plan get-togethers with family and friends: invites, RSVPs, what to bring, and a shared calendar.",
    "icon": "https://hivebuilt.dev/ping-icon.png",
    "ios": "6799301780",
    "android": "com.pingmobileapp.ping"
  },
  {
    "id": "dev.hivebuilt.doublesfornothing",
    "name": "Doubles for Nothing",
    "pitch": "The dice dare party game for game nights and get-togethers.",
    "icon": "https://hivebuilt.dev/doubles-for-nothing/icon.png",
    "ios": "6832406576",
    "android": null
  },
  {
    "id": "dev.hivebuilt.readyshelf",
    "name": "Rainy Day Pantry",
    "pitch": "Build your emergency water and food storage step by step, and keep track of what's on the shelf.",
    "icon": "https://hivebuilt.dev/rainy-day-pantry/icon.png",
    "ios": "6834916681",
    "android": "dev.hivebuilt.readyshelf"
  },
  {
    "id": "dev.hivebuilt.porchstand",
    "name": "Porch Stand",
    "pitch": "See what porch and farm stands near you have out right now, or post what your own stand has today.",
    "icon": "https://hivebuilt.dev/porch-stand/icon.png",
    "ios": "6835310225",
    "android": null
  },
  {
    "id": "com.tryrvnb.app",
    "name": "RVnB",
    "pitch": "Free overnight RV stays at farms, wineries and local businesses. Hosts list a spot for free at tryrvnb.com.",
    "icon": "https://hivebuilt.dev/rvnb-icon.png",
    "ios": "6822109903",
    "android": "com.tryrvnb.app"
  },
  {
    "id": "dev.hivebuilt.hesaidshesaid",
    "name": "He Said, She Said",
    "pitch": "The party game where you guess whether your friends are telling the truth.",
    "icon": "https://hivebuilt.dev/he-said-she-said/icon.png",
    "ios": "6832744276",
    "android": null
  },
  {
    "id": "dev.hivebuilt.roadrivals",
    "name": "Road Rivals",
    "pitch": "Road trip spotting games with one live leaderboard for everyone in the car. Passengers only.",
    "icon": "https://hivebuilt.dev/road-rivals/icon.png",
    "ios": "6832172110",
    "android": null
  },
  {
    "id": "dev.hivebuilt.gardenwalk",
    "name": "Sow & Grow",
    "pitch": "Plan your garden around your own frost dates: when to start seeds, plant, water, feed and harvest.",
    "icon": "https://hivebuilt.dev/sow-and-grow/icon.png",
    "ios": "6834574787",
    "android": "dev.hivebuilt.gardenwalk"
  },
  {
    "id": "dev.hivebuilt.yardwalk",
    "name": "Yard Walk",
    "pitch": "A hive tracker for walking the bee yard: big buttons, quick notes, and to-dos that keep themselves.",
    "icon": "https://hivebuilt.dev/yard-walk/icon.png",
    "ios": "6832870504",
    "android": null
  },
  {
    "id": "dev.hivebuilt.tidyyear",
    "name": "Tidy Year",
    "pitch": "A house cleaning plan for the whole year, shared with the family.",
    "icon": "https://hivebuilt.dev/tidy-year/icon.png",
    "ios": "6834958962",
    "android": "dev.hivebuilt.tidyyear"
  },
  {
    "id": "dev.hivebuilt.homeupkeep",
    "name": "Tune-Up",
    "pitch": "Home and car maintenance reminders, spread evenly across the year.",
    "icon": "https://hivebuilt.dev/tune-up/icon.png",
    "ios": "6834908926",
    "android": "dev.hivebuilt.homeupkeep"
  },
  {
    "id": "dev.hivebuilt.recipebox",
    "name": "Crumb Box",
    "pitch": "Save recipes from websites, screenshots and handwritten cards, and bake with cups or grams.",
    "icon": "https://hivebuilt.dev/crumb-box/icon.png",
    "ios": "6838196322",
    "android": null
  },
  {
    "id": "dev.hivebuilt.localperks",
    "name": "Main Street Perks",
    "pitch": "Punch-card rewards for local businesses, all in one app.",
    "icon": "https://hivebuilt.dev/main-street-perks/icon.png",
    "ios": "6835002754",
    "android": null
  },
  {
    "id": "dev.hivebuilt.sprinklesprint",
    "name": "Gumdrop Dash",
    "pitch": "A candy-matching race game for kids.",
    "icon": "https://hivebuilt.dev/gumdrop-dash/icon.png",
    "ios": "6834923290",
    "android": null
  }
];

let cached: HiveApp[] | null = null;

const me = Constants.expoConfig?.ios?.bundleIdentifier ?? Constants.expoConfig?.android?.package ?? '';
const myName = Constants.expoConfig?.name ?? '';

function forThisPhone(list: HiveApp[]) {
  return list.filter((a) => a.id !== me && a.name !== myName && (Platform.OS === 'android' ? !!a.android : !!a.ios));
}

// Tags each link with the app it came from, so the stores can count installs from this screen.
// Apple's provider token (App Store Connect > Analytics > Campaigns); empty = untagged iPhone links.
const APPLE_PT = '129282446';
const from = myName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
const playRef = encodeURIComponent(`utm_source=${from}&utm_medium=inapp&utm_campaign=moreapps`);

async function openStore(a: HiveApp) {
  const appleQ = APPLE_PT ? `?pt=${APPLE_PT}&ct=inapp-${from}&mt=8` : '';
  const native =
    Platform.OS === 'android'
      ? `market://details?id=${a.android}&referrer=${playRef}`
      : APPLE_PT
        ? `https://apps.apple.com/app/apple-store/id${a.ios}${appleQ}`
        : `itms-apps://apps.apple.com/app/id${a.ios}`;
  const web =
    Platform.OS === 'android'
      ? `https://play.google.com/store/apps/details?id=${a.android}&referrer=${playRef}`
      : `https://apps.apple.com/app/id${a.ios}${appleQ}`;
  try {
    await Linking.openURL(native);
  } catch {
    void Linking.openURL(web).catch(() => {});
  }
}

export default function MoreApps() {
  const dark = useColorScheme() === 'dark';
  const col = {
    bg: dark ? '#111214' : '#F6F5F2',
    card: dark ? '#1C1D21' : '#FFFFFF',
    ink: dark ? '#F2F2F2' : '#1A1A1A',
    sub: dark ? '#A8A8AD' : '#5C5C62',
    line: dark ? '#2C2D33' : '#E6E3DC',
    btn: dark ? '#F2B134' : '#1A1A1A',
    btnInk: dark ? '#1A1A1A' : '#FFFFFF',
  };
  const [apps, setApps] = useState<HiveApp[]>(forThisPhone(cached ?? FALLBACK));

  useEffect(() => {
    let live = true;
    fetch(LIST_URL)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { apps?: HiveApp[] } | null) => {
        if (!j?.apps?.length) return;
        cached = j.apps;
        if (live) setApps(forThisPhone(j.apps));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  return (
    <SafeAreaView edges={['top', 'bottom']} style={{ flex: 1, backgroundColor: col.bg }}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10 }}>
        <Text style={{ flex: 1, fontSize: 22, fontWeight: '700', color: col.ink }} accessibilityRole="header">
          More from HiveBuilt
        </Text>
        <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} hitSlop={12} accessibilityRole="button">
          <Text style={{ fontSize: 17, fontWeight: '600', color: col.ink }}>Done</Text>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 12, maxWidth: 640, width: '100%', alignSelf: 'center' }}>
        <Text style={{ fontSize: 15, color: col.sub, lineHeight: 21 }}>
          Small, simple apps from a one-person studio in Alpine, Utah. All free to download.
        </Text>
        {apps.map((a) => (
          <View
            key={a.id}
            style={{ flexDirection: 'row', gap: 12, alignItems: 'center', backgroundColor: col.card, borderRadius: 16, borderWidth: 1, borderColor: col.line, padding: 12 }}>
            <Image source={{ uri: a.icon }} style={{ width: 56, height: 56, borderRadius: 13, backgroundColor: col.line }} accessibilityIgnoresInvertColors />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontSize: 16, fontWeight: '700', color: col.ink }}>{a.name}</Text>
              <Text style={{ fontSize: 14, color: col.sub, lineHeight: 19 }}>{a.pitch}</Text>
            </View>
            <Pressable
              onPress={() => void openStore(a)}
              accessibilityRole="link"
              accessibilityLabel={`Get ${a.name}`}
              style={({ pressed }) => ({ backgroundColor: col.btn, opacity: pressed ? 0.7 : 1, borderRadius: 999, paddingHorizontal: 16, paddingVertical: 8 })}>
              <Text style={{ color: col.btnInk, fontWeight: '700', fontSize: 15 }}>Get</Text>
            </Pressable>
          </View>
        ))}
        <Pressable onPress={() => void Linking.openURL('https://hivebuilt.dev')} style={{ alignSelf: 'center', padding: 8 }} accessibilityRole="link">
          <Text style={{ color: col.sub, fontSize: 14, textDecorationLine: 'underline' }}>hivebuilt.dev</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}
