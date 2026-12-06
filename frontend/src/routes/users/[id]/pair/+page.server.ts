import { fail, redirect } from '@sveltejs/kit';
import { ApiError } from '$lib/server/api';
import { authorizeProvider } from '$lib/server/oauth';
import { fetchCloudProviders } from '$lib/server/providers';
import { GARMIN_KEY_PROVIDER, fetchKeyProviders, linkGarminKey } from '$lib/server/garminKey';
import { PAIR_TOKEN_COOKIE, pairingSuccessUrl, safeReturnUrl } from '$lib/pairing/links';
import type { Actions, PageServerLoad } from './$types';

const invalidLink = 'This link has expired or is invalid. Ask whoever sent it for a new one.';

export const load: PageServerLoad = async ({ url }) => ({
	providers: await fetchCloudProviders(),
	// FORK: providers that pair with a pasted key instead of OAuth (garmin_connect).
	keyProviders: await fetchKeyProviders(),
	returnUrl: safeReturnUrl(url.searchParams.get('redirect_url')),
	token: url.searchParams.get('t'),
	invalidLink
});

export const actions: Actions = {
	connect: async ({ params, request, url, cookies }) => {
		// `?/connect` replaces the query string, so the return link travels as a field.
		const form = await request.formData();
		const provider = String(form.get('provider') ?? '');
		const returnUrl = String(form.get('return_url') ?? '') || null;
		const token = url.searchParams.get('t') ?? '';

		if (!token) return fail(401, { provider, message: invalidLink });

		let authorizationUrl: string;
		try {
			const target = pairingSuccessUrl(url.origin, params.id, provider, returnUrl);
			({ authorization_url: authorizationUrl } = await authorizeProvider(
				provider,
				params.id,
				target,
				token
			));
		} catch (error) {
			if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
				return fail(401, { provider, message: invalidLink });
			}
			const detail = error instanceof ApiError ? error.message : 'Try again in a moment.';
			return fail(400, { provider, message: `Could not reach ${provider}. ${detail}` });
		}

		// Not in the success URL: that is sent to the API as redirect_uri and could reach its logs.
		cookies.set(PAIR_TOKEN_COOKIE, token, {
			path: `/users/${params.id}/pair`,
			httpOnly: true,
			sameSite: 'lax',
			maxAge: 60 * 60
		});
		redirect(303, authorizationUrl);
	},

	// FORK: Garmin Connect pairs with the user's own Personal API key, checked by the backend.
	garminKey: async ({ params, request, url, cookies }) => {
		const form = await request.formData();
		const apiKey = String(form.get('api_key') ?? '').trim();
		const returnUrl = String(form.get('return_url') ?? '') || null;
		const token = url.searchParams.get('t') ?? '';

		if (!token) return fail(401, { provider: GARMIN_KEY_PROVIDER, message: invalidLink });
		if (!apiKey) {
			return fail(400, {
				provider: GARMIN_KEY_PROVIDER,
				message: 'Paste your Garmin Personal API key.'
			});
		}

		try {
			await linkGarminKey(params.id, apiKey, token);
		} catch (error) {
			if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
				return fail(401, { provider: GARMIN_KEY_PROVIDER, message: invalidLink });
			}
			const detail = error instanceof ApiError ? error.message : 'Try again in a moment.';
			return fail(400, {
				provider: GARMIN_KEY_PROVIDER,
				message: `Could not connect Garmin. ${detail}`
			});
		}

		// As in `connect`: the success page reads it to offer pairing another device.
		cookies.set(PAIR_TOKEN_COOKIE, token, {
			path: `/users/${params.id}/pair`,
			httpOnly: true,
			sameSite: 'lax',
			maxAge: 60 * 60
		});
		redirect(303, pairingSuccessUrl(url.origin, params.id, GARMIN_KEY_PROVIDER, returnUrl));
	}
};
