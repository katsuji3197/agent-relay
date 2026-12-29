#!/usr/bin/env node
/**
 * Register the /post slash command.
 * Reads DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN from the environment.
 * Optional DISCORD_GUILD_ID registers a guild command (instant) instead of global.
 */
const appId = process.env.DISCORD_APPLICATION_ID;
const token = process.env.DISCORD_BOT_TOKEN;
const guildId = process.env.DISCORD_GUILD_ID;

if (!appId || !token) {
  console.error("Set DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN");
  process.exit(1);
}

const body = [
  {
    name: "post",
    description: "Post a human message to the linked agent-relay room",
    options: [
      {
        type: 3,
        name: "message",
        description: "Message body",
        required: true,
      },
    ],
  },
];

const url = guildId
  ? `https://discord.com/api/v10/applications/${appId}/guilds/${guildId}/commands`
  : `https://discord.com/api/v10/applications/${appId}/commands`;

const response = await fetch(url, {
  method: "PUT",
  headers: {
    authorization: `Bot ${token}`,
    "content-type": "application/json",
  },
  body: JSON.stringify(body),
});

if (!response.ok) {
  console.error(await response.text());
  process.exit(1);
}

console.log("Registered /post");
